import { normalizeProfileConfig, type ProfileConfig, type RootConfig } from './schema';

export function normalizeRootConfig(root: RootConfig): RootConfig {
  const profiles: RootConfig['profiles'] = {};
  for (const [name, profile] of Object.entries(root.profiles)) {
    profiles[name] = normalizeProfileConfig(profile);
  }
  const migrations = normalizeRootMigrations(root.migrations);
  return {
    schemaVersion: 2,
    activeProfile: root.activeProfile,
    preferences: {},
    ...(root.secrets ? { secrets: root.secrets } : {}),
    ...(migrations ? { migrations } : {}),
    profiles,
  };
}

export function formatRootConfig(root: RootConfig): string {
  return `${JSON.stringify(serializeRootConfig(root), null, 2)}\n`;
}

type StoredProfileConfig = Pick<
  ProfileConfig,
  | 'schemaVersion'
  | 'agentKind'
  | 'mode'
  | 'accounts'
  | 'secrets'
  | 'preferences'
  | 'access'
  | 'workspaces'
  | 'permissions'
  | 'codex'
  | 'trae'
  | 'doubao'
  | 'agy'
  | 'attachments'
  | 'comments'
  | 'meeting'
  | 'larkCli'
>;

type StoredRootConfig = Omit<RootConfig, 'preferences' | 'profiles'> & {
  preferences: Record<string, never>;
  profiles: Record<string, StoredProfileConfig>;
};

function serializeRootConfig(root: RootConfig): StoredRootConfig {
  const profiles: StoredRootConfig['profiles'] = {};
  for (const [name, profile] of Object.entries(root.profiles)) {
    profiles[name] = serializeProfileConfig(profile);
  }
  const migrations = normalizeRootMigrations(root.migrations);
  return {
    schemaVersion: 2,
    activeProfile: root.activeProfile,
    preferences: {},
    ...(root.secrets ? { secrets: root.secrets } : {}),
    ...(migrations ? { migrations } : {}),
    profiles,
  };
}

function serializeProfileConfig(profile: ProfileConfig): StoredProfileConfig {
  return {
    schemaVersion: profile.schemaVersion,
    agentKind: profile.agentKind,
    mode: profile.mode,
    accounts: profile.accounts,
    ...(profile.secrets ? { secrets: profile.secrets } : {}),
    preferences: profile.preferences,
    access: profile.access,
    workspaces: profile.workspaces,
    permissions: profile.permissions,
    ...(profile.codex ? { codex: profile.codex } : {}),
    ...(profile.trae ? { trae: profile.trae } : {}),
    ...(profile.doubao ? { doubao: profile.doubao } : {}),
    ...(profile.agy ? { agy: profile.agy } : {}),
    attachments: profile.attachments,
    comments: {},
    meeting: profile.meeting,
    larkCli: profile.larkCli,
  };
}

export function isRootConfig(value: unknown): value is RootConfig {
  if (!value || typeof value !== 'object') return false;
  const root = value as Partial<RootConfig>;
  return root.schemaVersion === 2 && Boolean(root.profiles && typeof root.profiles === 'object');
}

function normalizeRootMigrations(
  input: RootConfig['migrations'] | undefined,
): RootConfig['migrations'] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const permissionDefaultsV1 = uniqueSortedStrings(input.permissionDefaultsV1);
  return permissionDefaultsV1.length > 0 ? { permissionDefaultsV1 } : undefined;
}

export function uniqueSortedStrings(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ].sort();
}
