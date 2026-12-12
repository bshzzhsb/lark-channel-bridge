import type { CommentEvent, LarkChannel } from '@larksuite/channel';

import type { AgentAdapter } from '@/agent/types';
import type { Controls } from '@/commands';
import type { RunExecutor } from '@/runtime/run-executor';
import type { SessionCatalog } from '@/session/catalog';
import type { SessionStore } from '@/session/store';
import type { WorkspaceStore } from '@/workspace/store';

import type { ActiveRuns } from '../active-runs';

export interface CommentDeps {
  channel: LarkChannel;
  evt: CommentEvent;
  agent: AgentAdapter;
  sessions: SessionStore;
  sessionCatalog?: SessionCatalog;
  workspaces: WorkspaceStore;
  activeRuns?: ActiveRuns;
  executor: RunExecutor;
  controls: Controls;
}
