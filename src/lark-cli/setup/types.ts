import type { LarkChannelEnvContext } from '@/agent/lark-channel-env';
import type { AppPaths } from '@/config/app-paths';
import type { ProfileConfig } from '@/config/profile/schema';
import type { AppConfig } from '@/config/schema';

export interface LarkCliSetupOptions {
  /** Skip lark-cli auto-install + bind. */
  skipCheckLarkCli?: boolean;
  larkChannel?: LarkChannelEnvContext;
  bridgeConfig?: AppConfig;
  profileConfig?: ProfileConfig;
  appPaths?: AppPaths;
}
