import type { DetectedAgent } from '@/agent/detection';
import type { AppPaths } from '@/config/app-paths';
import type { ActiveBridgeMigrationConflictError } from '@/config/migrate-v2';
import type { AgentKind, ProfileConfig } from '@/config/profile/schema';
import type { AppConfig } from '@/config/schema';

export interface ResolveProfileRuntimeOptions {
  config?: string;
  profile?: string;
  agent?: string;
  workspace?: string;
  appId?: string;
  appSecret?: string;
  tenant?: string;
  allowBootstrap?: boolean;
  selectAgent?: (detected: DetectedAgent[]) => AgentKind | undefined | Promise<AgentKind | undefined>;
  handleActiveBridgeMigrationConflict?: (
    err: ActiveBridgeMigrationConflictError,
  ) => boolean | Promise<boolean>;
}

export interface ProfileRuntime {
  cfg: AppConfig & { agentKind?: AgentKind };
  profileConfig: ProfileConfig;
  configPath: string;
  appPaths: AppPaths;
  profile: string;
}
