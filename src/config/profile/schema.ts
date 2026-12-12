import { type AgentKind, isAcpAgentKind, isAgentKind } from '../agent-kinds';
import {
  type AccessMode,
  type CodexSandboxMode,
  normalizePermissions,
  type PermissionConfig,
  type PermissionSource,
  permissionsToLegacySandbox,
} from '../permissions';
import type { AppCredentials, AppPreferences, SecretsConfig } from '../schema';
import {
  normalizeAccess,
  normalizeAccounts,
  normalizeBinaryConfig,
  normalizeCodex,
  normalizeComments,
  normalizeLarkCli,
  normalizeMeeting,
  normalizePreferences,
  normalizeWorkspaces,
  numberOr,
} from './fields';
import type {
  AcpAgentConfig,
  AttachmentConfig,
  CodexConfig,
  LarkCliConfig,
  LarkCliIdentityPreset,
  ProfileAccess,
  ProfileConfig,
  ProfileMode,
  SandboxConfig,
} from './types';

export { MEETING_DEFAULTS } from './fields';
export type { AgentKind } from '../agent-kinds';
export type SandboxMode = CodexSandboxMode;
export type { AccessMode, PermissionConfig, PermissionSource };

export type {
  ProfileAccess,
  ProfileConfig,
  SandboxConfig,
  AcpAgentConfig,
  CodexConfig,
  AttachmentConfig,
  CommentConfig,
  MeetingRespondIn,
  MeetingSummaryTarget,
  MeetingConfig,
  LarkCliIdentityPreset,
  ProfileMode,
  LarkCliUserImportStatus,
  LarkCliConfig,
} from './types';

/**
 * The lark-cli identity preset that actually takes effect, after applying the
 * deployment-mode override. Team mode forces `bot-only` regardless of the
 * user's stored {@link LarkCliConfig.identityPreset} (which is preserved so it
 * comes back into effect when switching back to personal mode). This is the
 * single source of truth for "team mode forces bot-only" — every place that
 * applies the lark-cli identity policy should read through here.
 */
export function effectiveLarkCliIdentity(
  profile: Pick<ProfileConfig, 'mode' | 'larkCli'>,
): LarkCliIdentityPreset {
  return profile.mode === 'team' ? 'bot-only' : profile.larkCli.identityPreset;
}

export interface RootConfig {
  schemaVersion: 2;
  activeProfile: string;
  preferences: Record<string, never>;
  secrets?: SecretsConfig;
  migrations?: {
    permissionDefaultsV1?: string[];
  };
  profiles: Record<string, ProfileConfig>;
}

export interface CreateDefaultProfileConfigInput {
  agentKind: AgentKind;
  /** Deployment mode. Default 'personal'. */
  mode?: ProfileMode;
  accounts: {
    app: AppCredentials;
  };
  preferences?: AppPreferences;
  access?: Partial<ProfileAccess>;
  sandbox?: Partial<SandboxConfig>;
  permissions?: Partial<PermissionConfig>;
  codex?: CodexConfig;
  trae?: AcpAgentConfig;
  doubao?: AcpAgentConfig;
  agy?: AcpAgentConfig;
  secrets?: SecretsConfig;
}

export function createDefaultProfileConfig(input: CreateDefaultProfileConfigInput): ProfileConfig {
  return normalizeProfileConfig({
    schemaVersion: 2,
    ...input,
  });
}

export function normalizeProfileConfig(input: unknown): ProfileConfig {
  if (!input || typeof input !== 'object') {
    throw new Error('profile config must be an object');
  }
  const raw = input as {
    schemaVersion?: unknown;
    agentKind?: unknown;
    mode?: unknown;
    accounts?: unknown;
    secrets?: SecretsConfig;
    preferences?: (AppPreferences & { access?: Partial<ProfileAccess> }) | undefined;
    access?: Partial<ProfileAccess>;
    workspaces?: {
      default?: unknown;
      // Legacy workspace authorization fields are accepted for config
      // compatibility only; normalizeWorkspaces drops them.
      trusted?: unknown;
      trustedRoots?: unknown;
      riskFlags?: unknown;
    };
    sandbox?: Partial<SandboxConfig>;
    permissions?: Partial<PermissionConfig>;
    codex?: CodexConfig & { flags?: unknown };
    trae?: AcpAgentConfig;
    doubao?: AcpAgentConfig;
    agy?: AcpAgentConfig;
    attachments?: Partial<AttachmentConfig>;
    comments?: unknown;
    meeting?: unknown;
    larkCli?: unknown;
  };

  if (raw.schemaVersion !== 2) {
    throw new Error('profile schemaVersion must be 2');
  }
  if (!isAgentKind(raw.agentKind)) {
    throw new Error('agentKind must be claude, codex, trae, doubao or agy');
  }
  const accounts = normalizeAccounts(raw.accounts);
  if (raw.agentKind === 'codex' && !raw.codex) {
    throw new Error('codex profile requires codex configuration');
  }

  if (isAcpAgentKind(raw.agentKind) && !raw[raw.agentKind]) {
    throw new Error(`${raw.agentKind} profile requires ${raw.agentKind} configuration`);
  }

  const preferences = normalizePreferences(raw.preferences);
  const access = normalizeAccess(
    raw.access ?? raw.preferences?.access,
    raw.preferences?.requireMentionInGroup,
  );
  const { permissions, source: permissionSource } = normalizePermissions({
    permissions: raw.permissions,
    sandbox: raw.sandbox,
  });
  const sandbox = permissionsToLegacySandbox(permissions);
  const workspaces = normalizeWorkspaces(raw.workspaces);
  const comments = normalizeComments(raw.comments);
  const meeting = normalizeMeeting(raw.meeting);
  const larkCli = normalizeLarkCli(raw.larkCli);

  return {
    schemaVersion: 2,
    agentKind: raw.agentKind,
    mode: raw.mode === 'team' ? 'team' : 'personal',
    accounts,
    ...(raw.secrets ? { secrets: raw.secrets } : {}),
    preferences,
    access,
    workspaces,
    sandbox,
    permissions,
    permissionSource,
    ...(raw.codex ? { codex: normalizeCodex(raw.codex) } : {}),
    ...(raw.trae ? { trae: normalizeBinaryConfig('trae', raw.trae) } : {}),
    ...(raw.doubao ? { doubao: normalizeBinaryConfig('doubao', raw.doubao) } : {}),
    ...(raw.agy ? { agy: normalizeBinaryConfig('agy', raw.agy) } : {}),
    attachments: {
      maxCount: numberOr(raw.attachments?.maxCount, 10),
      maxBytes: numberOr(raw.attachments?.maxBytes, 100 * 1024 * 1024),
      maxFileBytes: numberOr(raw.attachments?.maxFileBytes, 25 * 1024 * 1024),
      imageMaxBytes: numberOr(raw.attachments?.imageMaxBytes, 25 * 1024 * 1024),
      cacheTtlMs: numberOr(raw.attachments?.cacheTtlMs, 24 * 60 * 60 * 1000),
      cacheMaxBytes: numberOr(raw.attachments?.cacheMaxBytes, 512 * 1024 * 1024),
    },
    comments,
    meeting,
    larkCli,
  };
}
