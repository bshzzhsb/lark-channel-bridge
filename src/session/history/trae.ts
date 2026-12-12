import { listAppServerThreads, ThreadHistoryError } from './app-server';
import type { ThreadHistoryEntry, ThreadHistoryOptions } from './types';

export type {
  ThreadHistoryEntry as TraeThreadHistoryEntry,
  ThreadHistoryOptions as ListTraeThreadHistoryOptions,
} from './types';

export class TraeHistoryError extends ThreadHistoryError {}

export function listTraeThreadHistory(options: ThreadHistoryOptions): Promise<ThreadHistoryEntry[]> {
  // TRAE 的历史来源还包含 ACP 会话。
  return listAppServerThreads({
    ...options,
    agentName: 'traecli',
    errorClass: TraeHistoryError,
    sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'acp', 'unknown'],
  });
}
