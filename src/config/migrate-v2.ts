import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { writeFileAtomic } from '@/platform/atomic-write';
import { resolveWorkingDirectory } from '@/policy/workspace';

import { resolveAppPaths } from './app-paths';
import { assertNoActiveOldProcesses } from './migration-processes';
import {
  type AcpAgentConfig,
  type AgentKind,
  type CodexConfig,
  createDefaultProfileConfig,
  type RootConfig,
} from './profile/schema';
import { markPermissionDefaultsMigration, saveRootConfig } from './profile/store';
import type { AppConfig } from './schema';

export {
  type ActiveBridgeMigrationProcess,
  ActiveBridgeMigrationConflictError,
} from './migration-processes';

type LegacyAgentKind = 'claude' | 'codex' | 'trae';

// 旧版配置只支持这三种 Agent，新接入的 CLI 必须创建独立 Profile。
export function supportsLegacyMigration(kind: AgentKind): kind is LegacyAgentKind {
  return kind === 'claude' || kind === 'codex' || kind === 'trae';
}

export interface MigrateV2Options {
  rootDir?: string;
  profile?: string;
  configFile?: string;
  workspace?: string;
  agentKind?: LegacyAgentKind;
  codex?: CodexConfig;
  trae?: AcpAgentConfig;
}

export interface MigrateV2Result {
  migrated: boolean;
  profile: string;
}

interface LegacyConfig extends Partial<AppConfig> {
  app?: AppConfig['accounts']['app'];
  schemaVersion?: unknown;
}

const STATE_ENTRIES = [
  'sessions.json',
  'workspaces.json',
  'secrets.enc',
  '.keystore.salt',
  'media',
  'logs',
] as const;

export async function migrateV1ToV2(opts: MigrateV2Options = {}): Promise<MigrateV2Result> {
  const paths = resolveAppPaths(opts);
  const profile = paths.profile;
  const configFile = opts.configFile ?? paths.configFile;

  let rawConfig: string;
  try {
    rawConfig = await readFile(configFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { migrated: false, profile };
    }
    throw err;
  }

  const parsed = JSON.parse(rawConfig) as LegacyConfig | RootConfig;
  if ((parsed as RootConfig).schemaVersion === 2) {
    return { migrated: false, profile: (parsed as RootConfig).activeProfile ?? profile };
  }

  await assertNoActiveOldProcesses([paths.userRegistryFile, join(paths.rootDir, 'processes.json')]);

  const legacy = parsed as LegacyConfig;
  const app = legacy.accounts?.app ?? legacy.app;
  if (!app?.id || !app.secret || (app.tenant !== 'feishu' && app.tenant !== 'lark')) {
    throw new Error('legacy config is missing accounts.app');
  }

  const legacyDefaultWorkspace = opts.workspace
    ? await resolveBootstrapWorkspace(opts.workspace)
    : await collectLegacyDefaultWorkspace(paths.rootDir);
  const agentKind = opts.agentKind ?? 'claude';
  const profileConfig = createDefaultProfileConfig({
    agentKind,
    accounts: { app },
    preferences: legacy.preferences,
    access: {
      ...legacy.preferences?.access,
      requireMentionInGroup: legacy.preferences?.requireMentionInGroup,
    },
    ...(agentKind === 'codex' && opts.codex ? { codex: opts.codex } : {}),
    ...(agentKind === 'trae' && opts.trae ? { trae: opts.trae } : {}),
  });
  if (legacyDefaultWorkspace) {
    profileConfig.workspaces = {
      ...profileConfig.workspaces,
      default: legacyDefaultWorkspace,
    };
  }

  const next: RootConfig = markPermissionDefaultsMigration(
    {
      schemaVersion: 2,
      activeProfile: profile,
      preferences: {},
      ...(legacy.secrets ? { secrets: legacy.secrets } : {}),
      profiles: {
        [profile]: profileConfig,
      },
    },
    profile,
  );

  const moved: Array<{ from: string; to: string }> = [];
  try {
    await mkdir(paths.profileDir, { recursive: true });
    await copyFile(configFile, `${configFile}.bak`);
    await moveStateEntries(paths.rootDir, paths.profileDir, moved);
    await saveRootConfig(next, configFile);
    await writeFileAtomic(paths.activeProfileFile, `${profile}\n`, { mode: 0o600 });
    return { migrated: true, profile };
  } catch (err) {
    await rollbackMoves(moved);
    await writeFile(configFile, rawConfig, 'utf8').catch(() => {});
    await rm(paths.activeProfileFile, { force: true }).catch(() => {});
    throw err;
  }
}

async function moveStateEntries(
  rootDir: string,
  profileDir: string,
  moved: Array<{ from: string; to: string }>,
): Promise<void> {
  for (const name of STATE_ENTRIES) {
    const from = join(rootDir, name);
    const to = join(profileDir, name);
    if (!(await exists(from))) continue;
    if (await exists(to)) {
      throw new Error(`profile state already exists: ${to}`);
    }
    await mkdir(dirname(to), { recursive: true });
    await rename(from, to);
    moved.push({ from, to });
  }
}

async function rollbackMoves(moved: Array<{ from: string; to: string }>): Promise<void> {
  for (const item of moved.reverse()) {
    if (!(await exists(item.to))) continue;
    await mkdir(dirname(item.from), { recursive: true }).catch(() => {});
    await rename(item.to, item.from).catch(() => {});
  }
}

async function resolveBootstrapWorkspace(workspace: string): Promise<string> {
  const resolved = await resolveWorkingDirectory(workspace);
  if (!resolved.ok) throw new Error(resolved.userVisible);
  return resolved.cwdRealpath;
}

export async function collectLegacyDefaultWorkspace(rootDir: string): Promise<string | undefined> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(rootDir, 'workspaces.json'), 'utf8')) as unknown;
  } catch {
    return undefined;
  }

  const candidates = legacyWorkspaceCandidates(parsed);
  const imported: string[] = [];
  for (const candidate of candidates) {
    const workspace = await resolveWorkingDirectory(candidate);
    if (workspace.ok) imported.push(workspace.cwdRealpath);
  }
  return uniqueStrings(imported)[0];
}

function legacyWorkspaceCandidates(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const data = value as {
    chats?: Record<string, { cwd?: unknown }>;
    named?: Record<string, unknown>;
  };
  const candidates: string[] = [];
  for (const chat of Object.values(data.chats ?? {})) {
    if (typeof chat?.cwd === 'string') candidates.push(chat.cwd);
  }
  for (const cwd of Object.values(data.named ?? {})) {
    if (typeof cwd === 'string') candidates.push(cwd);
  }
  return uniqueStrings(candidates);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort();
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
