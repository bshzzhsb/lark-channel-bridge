export type ThreadSourceKind = 'cli' | 'vscode' | 'exec' | 'appServer' | 'acp' | 'unknown';

export interface ThreadHistoryEntry {
  threadId: string;
  sessionId?: string;
  preview: string;
  cwd: string;
  createdAtMs: number;
  updatedAtMs: number;
  source: string;
  name?: string;
}

export type HistoryErrorCode = 'spawn-failed' | 'timeout' | 'app-server-error' | 'malformed-response';

export interface ThreadHistoryOptions {
  binary: string;
  cwd: string;
  limit: number;
  timeoutMs?: number;
}

export interface ThreadListOptions extends ThreadHistoryOptions {
  sourceKinds: readonly ThreadSourceKind[];
  useStateDbOnly?: boolean;
}
