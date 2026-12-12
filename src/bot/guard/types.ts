import type { LarkChannel } from '@larksuite/channel';

import type { AgentRunRequest, AgentRunResult, Controls } from '@/commands';
import type { SessionStore } from '@/session/store';
import type { WorkspaceStore } from '@/workspace/store';

import type { GuardStore } from './store';

export interface GuardDeps {
  channel: LarkChannel;
  controls: Controls;
  store: GuardStore;
  sessions: SessionStore;
  workspaces: WorkspaceStore;
  runAgent: (request: AgentRunRequest) => Promise<AgentRunResult>;
}
