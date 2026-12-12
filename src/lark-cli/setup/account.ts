import { readFile } from 'node:fs/promises';

import type { AppPaths } from '@/config/app-paths';
import {
  type LarkCliConfig,
  type LarkCliIdentityPreset,
  type LarkCliUserImportStatus,
} from '@/config/profile/schema';
import { loadRootConfig, saveRootConfig, withConfigFileLock } from '@/config/profile/store';
import type { AppConfig } from '@/config/schema';
import { log } from '@/core/logger';
import { hasLarkCliUserAuth, hasStructuredLarkCliUserAuth } from '@/lark-cli/identity-policy';
import { writeFileAtomic } from '@/platform/atomic-write';

import { parseCliJson } from '../output';
import type { RunResult } from '../process';
import { runLarkConfig } from './config';
import type { LarkCliSetupOptions } from './types';

interface PrivateTargetStatus {
  sameApp: boolean;
  identityPreset?: LarkCliIdentityPreset;
  hasUserAuth: boolean;
}

export async function readPrivateTarget(
  appPaths: AppPaths,
  cfg: AppConfig,
): Promise<PrivateTargetStatus> {
  try {
    const raw = JSON.parse(await readFile(appPaths.larkCliTargetConfigFile, 'utf8')) as {
      apps?: Array<{
        appId?: string;
        brand?: string;
        defaultAs?: string;
        strictMode?: string;
        users?: unknown;
      }>;
    };
    const app = raw.apps?.find(
      (candidate) =>
        candidate.appId === cfg.accounts.app.id && candidate.brand === cfg.accounts.app.tenant,
    );
    if (!app) {
      return { sameApp: false, hasUserAuth: false };
    }
    if (typeof app.users === 'string') {
      app.users = null;
      try {
        await writeFileAtomic(appPaths.larkCliTargetConfigFile, `${JSON.stringify(raw, null, 2)}\n`, {
          mode: 0o600,
        });
      } catch (err) {
        log.warn('lark-cli', 'private-target-repair-failed', {
          profile: appPaths.profile,
          err: errorMessage(err),
        });
      }
    }
    return {
      sameApp: true,
      identityPreset: larkCliIdentityPresetForTarget(app),
      hasUserAuth: hasStructuredLarkCliUserAuth(app.users),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { sameApp: false, hasUserAuth: false };
    log.warn('lark-cli', 'private-target-read-failed', {
      profile: appPaths.profile,
      err: errorMessage(err),
    });
    return { sameApp: false, hasUserAuth: false };
  }
}

function larkCliIdentityPresetForTarget(app: {
  defaultAs?: string;
  strictMode?: string;
}): LarkCliIdentityPreset | undefined {
  if (app.defaultAs === 'bot' && app.strictMode === 'bot') return 'bot-only';
  if (app.defaultAs === 'auto' && app.strictMode === 'off') return 'user-default';
  return undefined;
}

export function shouldSkipLocalUserImport(config: LarkCliConfig | undefined): boolean {
  return config?.identityPreset === 'bot-only' && config.localUserImport?.reason === 'manual-bot-only';
}

export function shouldAttemptLocalUserImport(opts: LarkCliSetupOptions): boolean {
  return opts.profileConfig !== undefined && !shouldSkipLocalUserImport(opts.profileConfig.larkCli);
}

export async function privateSameAppUserReady(
  profileArgs: string[],
  larkChannelEnv: NodeJS.ProcessEnv | undefined,
  cfg: AppConfig,
): Promise<boolean> {
  const result = await runLarkConfig(profileArgs, ['show'], larkChannelEnv);
  if (!result.success) return false;
  const parsed = parseCliJson(result.output);
  if (!parsed || typeof parsed !== 'object') return false;
  const app = parsed as { appId?: unknown; brand?: unknown; users?: unknown };
  return (
    app.appId === cfg.accounts.app.id &&
    app.brand === cfg.accounts.app.tenant &&
    hasLarkCliUserAuth(app.users)
  );
}

export async function detectLocalSameAppUser(
  cfg: AppConfig,
  env?: NodeJS.ProcessEnv,
): Promise<{ status: LarkCliUserImportStatus; reason: string; users?: unknown }> {
  const result = await runLarkConfig([], ['show'], env);
  if (!result.success) return { status: 'failed', reason: 'local-config-show-failed' };
  const parsed = parseCliJson(result.output);
  if (!parsed || typeof parsed !== 'object') {
    return { status: 'failed', reason: 'local-config-show-invalid-json' };
  }
  const local = parsed as {
    appId?: unknown;
    brand?: unknown;
    users?: unknown;
  };
  if (local.appId !== cfg.accounts.app.id || local.brand !== cfg.accounts.app.tenant) {
    return { status: 'skipped-no-local-user', reason: 'local-app-mismatch' };
  }
  if (!hasLarkCliUserAuth(local.users)) {
    return { status: 'skipped-no-local-user', reason: 'local-user-missing' };
  }
  const users =
    (await readLocalSameAppUsers(result.output, cfg)) ??
    (hasStructuredLarkCliUserAuth(local.users) ? local.users : undefined);
  if (!users) {
    return { status: 'skipped-no-local-user', reason: 'local-user-unstructured' };
  }
  return {
    status: 'imported',
    reason: 'same-app-local-user',
    users,
  };
}

async function readLocalSameAppUsers(output: string, cfg: AppConfig): Promise<unknown | undefined> {
  const configPath = parseLarkCliConfigPath(output);
  if (!configPath) return undefined;
  try {
    const raw = JSON.parse(await readFile(configPath, 'utf8')) as {
      apps?: Array<{
        appId?: string;
        brand?: string;
        users?: unknown;
      }>;
    };
    const app = raw.apps?.find(
      (candidate) =>
        candidate.appId === cfg.accounts.app.id && candidate.brand === cfg.accounts.app.tenant,
    );
    return hasStructuredLarkCliUserAuth(app?.users) ? app?.users : undefined;
  } catch {
    return undefined;
  }
}

function parseLarkCliConfigPath(output: string): string | undefined {
  const line = output
    .split(/\r?\n/)
    .find((candidate) => /^Config file path:\s*/i.test(candidate.trim()));
  const value = line?.replace(/^Config file path:\s*/i, '').trim();
  return value || undefined;
}

export async function copyLocalUsersToPrivateTarget(
  appPaths: AppPaths,
  cfg: AppConfig,
  users: unknown,
): Promise<boolean> {
  if (!hasStructuredLarkCliUserAuth(users)) return false;
  try {
    const raw = JSON.parse(await readFile(appPaths.larkCliTargetConfigFile, 'utf8')) as {
      apps?: Array<{
        appId?: string;
        brand?: string;
        users?: unknown;
      }>;
    };
    const app = raw.apps?.find(
      (candidate) =>
        candidate.appId === cfg.accounts.app.id && candidate.brand === cfg.accounts.app.tenant,
    );
    if (!app || hasStructuredLarkCliUserAuth(app.users)) return false;
    app.users = users;
    await writeFileAtomic(appPaths.larkCliTargetConfigFile, `${JSON.stringify(raw, null, 2)}\n`, {
      mode: 0o600,
    });
    return true;
  } catch {
    return false;
  }
}

export async function switchLarkCliIdentityPolicy(
  profileArgs: string[],
  larkChannelEnv: NodeJS.ProcessEnv | undefined,
  identityPreset: LarkCliIdentityPreset,
): Promise<RunResult> {
  const strictMode = identityPreset === 'user-default' ? 'off' : 'bot';
  const defaultAs = identityPreset === 'user-default' ? 'auto' : 'bot';
  const strictResult = await runLarkConfig(profileArgs, ['strict-mode', strictMode], larkChannelEnv);
  if (!strictResult.success) return strictResult;
  return runLarkConfig(profileArgs, ['default-as', defaultAs], larkChannelEnv);
}

export async function persistLarkCliConfig(
  opts: LarkCliSetupOptions,
  update: {
    identityPreset: LarkCliIdentityPreset;
    importStatus: LarkCliUserImportStatus;
    reason: string;
  },
): Promise<void> {
  const appPaths = opts.appPaths;
  if (!appPaths) return;
  const now = new Date().toISOString();
  const localUserImport = {
    status: update.importStatus,
    attemptedAt: now,
    ...(update.importStatus === 'imported' ? { importedAt: now } : {}),
    reason: update.reason,
  };
  const nextLarkCli = {
    identityPreset: update.identityPreset,
    localUserImport,
  };
  let persistAttempted = false;
  let saveSucceeded = false;
  try {
    await withConfigFileLock(appPaths.configFile, async () => {
      const root = await loadRootConfig(appPaths.configFile);
      if (!root) return;
      const profile = root.profiles[appPaths.profile];
      if (!profile) return;
      root.profiles[appPaths.profile] = {
        ...profile,
        larkCli: nextLarkCli,
      };
      persistAttempted = true;
      await saveRootConfig(root, appPaths.configFile);
      saveSucceeded = true;
    });
  } catch (err) {
    log.warn('lark-cli', 'profile-config-persist-failed', {
      profile: appPaths.profile,
      err: errorMessage(err),
    });
    if (saveSucceeded && opts.profileConfig) {
      opts.profileConfig.larkCli = nextLarkCli;
    }
    return;
  }
  if (!persistAttempted) return;
  if (opts.profileConfig) {
    opts.profileConfig.larkCli = nextLarkCli;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
