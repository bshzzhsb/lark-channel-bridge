import { join } from 'node:path';

import { listAppServerThreads, ThreadHistoryError } from './app-server';
import type { ThreadHistoryEntry, ThreadHistoryOptions, ThreadSourceKind } from './types';

export type {
  ThreadSourceKind as CodexThreadSourceKind,
  ThreadHistoryEntry as CodexThreadHistoryEntry,
  HistoryErrorCode as CodexHistoryErrorCode,
} from './types';

export class CodexHistoryError extends ThreadHistoryError {}

export interface ListCodexThreadHistoryOptions extends ThreadHistoryOptions {
  profileStateDir: string;
  codexHome?: string;
  inheritCodexHome?: boolean;
  sourceKinds?: readonly ThreadSourceKind[];
  useStateDbOnly?: boolean;
}

export function listCodexThreadHistory(
  options: ListCodexThreadHistoryOptions,
): Promise<ThreadHistoryEntry[]> {
  // 只有 Codex 读取配置中的 CODEX_HOME，其他协议兼容客户端保留自身环境。
  const env: NodeJS.ProcessEnv = {};
  if (options.codexHome) {
    env.CODEX_HOME = options.codexHome;
  } else if (options.inheritCodexHome === false) {
    env.CODEX_HOME = join(options.profileStateDir, 'codex-home');
  }

  return listAppServerThreads({
    ...options,
    agentName: 'codex',
    errorClass: CodexHistoryError,
    env,
    sourceKinds: options.sourceKinds ?? ['cli', 'vscode', 'exec', 'appServer', 'unknown'],
  });
}
