import { mkdir, readFile, realpath } from 'node:fs/promises';

import type { AppPaths } from '@/config/app-paths';
import {
  ActiveBridgeMigrationConflictError,
  collectLegacyDefaultWorkspace,
  migrateV1ToV2,
  type MigrateV2Options,
} from '@/config/migrate-v2';
import { permissionsToLegacySandbox } from '@/config/permissions';
import { type ProfileConfig, type RootConfig } from '@/config/profile/schema';
import { hasPermissionDefaultsMigration, markPermissionDefaultsMigration } from '@/config/profile/store';

import { resolveBootstrapWorkspace } from './factory';
import type { ResolveProfileRuntimeOptions } from './types';

export function upgradeLegacyRuntimeDefaults(
  rootConfig: RootConfig,
  profile: string,
): { rootConfig: RootConfig; changed: boolean; permissions: boolean; codex: boolean } {
  const profileConfig = rootConfig.profiles[profile];
  if (!profileConfig) {
    return { rootConfig, changed: false, permissions: false, codex: false };
  }

  const permissionDefaultsMigrated = hasPermissionDefaultsMigration(rootConfig, profile);
  const shouldUpgradeClaudeDefaultPermissions =
    !permissionDefaultsMigrated &&
    profileConfig.agentKind === 'claude' &&
    !profileConfig.permissions.claude?.permissionMode &&
    profileConfig.permissions.defaultAccess === 'workspace' &&
    profileConfig.permissions.maxAccess === 'workspace';
  const legacySandboxPolicy = profileConfig.permissionSource === 'sandbox';
  const nextPermissions = shouldUpgradeClaudeDefaultPermissions
    ? { defaultAccess: 'full' as const, maxAccess: 'full' as const }
    : profileConfig.permissions;
  const legacyCodexDefaults = profileConfig.permissionSource !== 'permissions';
  const legacyIsolatedCodexHome =
    legacyCodexDefaults &&
    profileConfig.agentKind === 'codex' &&
    Boolean(profileConfig.codex) &&
    !profileConfig.codex?.codexHome &&
    profileConfig.codex?.inheritCodexHome === false;
  const legacyIgnoredUserConfig =
    legacyCodexDefaults &&
    profileConfig.agentKind === 'codex' &&
    Boolean(profileConfig.codex) &&
    !profileConfig.codex?.codexHome &&
    profileConfig.codex?.ignoreUserConfig === true;
  const permissionsChanged = legacySandboxPolicy || shouldUpgradeClaudeDefaultPermissions;
  const permissionDefaultsMarkerChanged = !permissionDefaultsMigrated;
  const codexChanged = legacyIsolatedCodexHome || legacyIgnoredUserConfig;
  if (!permissionsChanged && !codexChanged && !permissionDefaultsMarkerChanged) {
    return { rootConfig, changed: false, permissions: false, codex: false };
  }

  const nextProfile: ProfileConfig = {
    ...profileConfig,
    ...(permissionsChanged
      ? {
          permissions: nextPermissions,
          permissionSource: 'permissions' as const,
          sandbox: permissionsToLegacySandbox(nextPermissions),
        }
      : {}),
    ...(profileConfig.codex
      ? {
          codex: {
            ...profileConfig.codex,
            ...(legacyIsolatedCodexHome ? { inheritCodexHome: true } : {}),
            ...(legacyIgnoredUserConfig ? { ignoreUserConfig: false } : {}),
          },
        }
      : {}),
  };

  const nextRoot = {
    ...rootConfig,
    profiles: {
      ...rootConfig.profiles,
      [profile]: nextProfile,
    },
  };

  return {
    changed: true,
    permissions: permissionsChanged,
    codex: codexChanged,
    rootConfig: permissionDefaultsMarkerChanged
      ? markPermissionDefaultsMigration(nextRoot, profile)
      : nextRoot,
  };
}

export async function ensureProfileDefaultWorkspace(
  rootConfig: RootConfig,
  profile: string,
  appPaths: AppPaths,
): Promise<{ rootConfig: RootConfig; changed: boolean }> {
  const profileConfig = rootConfig.profiles[profile];
  if (!profileConfig || profileConfig.workspaces.default) {
    return { rootConfig, changed: false };
  }

  await mkdir(appPaths.defaultWorkspaceDir, { recursive: true, mode: 0o700 });
  const defaultWorkspace = await realpath(appPaths.defaultWorkspaceDir);
  const nextProfile: ProfileConfig = {
    ...profileConfig,
    workspaces: {
      ...profileConfig.workspaces,
      default: defaultWorkspace,
    },
  };

  return {
    changed: true,
    rootConfig: {
      ...rootConfig,
      profiles: {
        ...rootConfig.profiles,
        [profile]: nextProfile,
      },
    },
  };
}

export async function resolveConvertedLegacyDefaultWorkspace(
  opts: ResolveProfileRuntimeOptions,
  appPaths: AppPaths,
): Promise<string> {
  if (opts.workspace) return resolveBootstrapWorkspace(opts.workspace);
  const legacyDefault = await collectLegacyDefaultWorkspace(appPaths.rootDir);
  if (legacyDefault) return legacyDefault;
  await mkdir(appPaths.defaultWorkspaceDir, { recursive: true, mode: 0o700 });
  return realpath(appPaths.defaultWorkspaceDir);
}

export async function hasLegacyConfig(configPath: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  const parsed = JSON.parse(raw) as { schemaVersion?: unknown };
  return parsed.schemaVersion !== 2;
}

export async function migrateV1ToV2WithActiveBridgeHandling(
  options: MigrateV2Options,
  handler: ResolveProfileRuntimeOptions['handleActiveBridgeMigrationConflict'],
): Promise<void> {
  for (;;) {
    try {
      await migrateV1ToV2(options);
      return;
    } catch (err) {
      if (!(err instanceof ActiveBridgeMigrationConflictError) || !handler) throw err;
      const shouldRetry = await handler(err);
      if (!shouldRetry) throw err;
    }
  }
}
