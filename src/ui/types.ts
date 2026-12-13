import type { LarkChannel } from '@larksuite/channel';

import type { KnownChat } from '@/bot/lark-info';
import type { MutableProfileState } from '@/config/config-ops';

import type { ProfileProcesses } from './profile/processes';

/**
 * The per-profile runtime backing live settings and access changes. Uses the
 * same config operations as the chat `/config` form.
 */
export interface UiRuntime extends MutableProfileState {
  botOwnerId?: string;
  knownChats?: KnownChat[];
  refreshOwner(channel?: LarkChannel): Promise<void>;
  restart(opts?: { wait?: boolean }): Promise<void>;
}

export interface UiServerDeps {
  version: string;
  rootDir?: string;
  port?: number;
  publicOrigin?: string;
  processes?: ProfileProcesses;
  consoleLifecycle?: { instance: string; inheritedToken?: string; stop(): void };
}

export interface UiServerHandle {
  url: string;
  token: string;
  port: number;
  close(): Promise<void>;
}
