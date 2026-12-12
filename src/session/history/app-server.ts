import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { mergeProcessEnv, type SpawnedProcessByStdio, spawnProcess } from '@/platform/spawn';

import {
  errorMessage,
  initializeRequest,
  listRequest,
  parseThreadListResponse,
  recordValue,
} from './protocol';
import type { HistoryErrorCode, ThreadHistoryEntry, ThreadListOptions } from './types';

export class ThreadHistoryError extends Error {
  constructor(
    readonly code: HistoryErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

interface AppServerOptions extends ThreadListOptions {
  agentName: string;
  env?: NodeJS.ProcessEnv;
  errorClass: typeof ThreadHistoryError;
}

type AppServerChild = SpawnedProcessByStdio<Writable, Readable, Readable>;

const DEFAULT_HISTORY_TIMEOUT_MS = 5000;

export async function listAppServerThreads(options: AppServerOptions): Promise<ThreadHistoryEntry[]> {
  const { agentName, errorClass: HistoryError } = options;
  const child = spawnProcess(options.binary, ['app-server', '--listen', 'stdio://'], {
    env: mergeProcessEnv(process.env, options.env ?? {}),
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as AppServerChild;

  const timeoutMs = options.timeoutMs ?? DEFAULT_HISTORY_TIMEOUT_MS;
  const stderrChunks: Buffer[] = [];
  let settled = false;
  let initialized = false;

  const result = await new Promise<ThreadHistoryEntry[]>((resolve, reject) => {
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let timer: ReturnType<typeof setTimeout> | undefined;

    const fail = (err: unknown): void => {
      if (settled) return;
      reject(err instanceof HistoryError ? err : new HistoryError('spawn-failed', errorMessage(err)));
      cleanup();
    };

    const cleanup = (): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      rl.close();
      child.removeListener('error', fail);
      child.stdin.removeListener('error', fail);
      child.stderr.removeAllListeners('data');
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    };

    timer = setTimeout(() => {
      reject(new HistoryError('timeout', `${agentName} history query timed out after ${timeoutMs}ms`));
      cleanup();
    }, timeoutMs);

    child.once('error', fail);
    child.stdin.once('error', fail);
    child.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    rl.on('line', (line) => {
      if (settled) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: unknown;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      const response = recordValue(msg);
      if (!response) return;
      // 先完成初始化握手，再发送 thread/list，忽略无关通知。
      if (response.id === 1 && !initialized) {
        if (response.error || !recordValue(response.result)) {
          fail(new HistoryError('app-server-error', `${agentName} app-server initialization failed`));
          return;
        }
        initialized = true;
        child.stdin.write(
          `${JSON.stringify({ method: 'initialized' })}\n${JSON.stringify(listRequest(options))}\n`,
          (err) => {
            if (err) fail(err);
          },
        );
        return;
      }
      if (response.id !== 2 || !initialized) return;
      if (response.error) {
        const err = recordValue(response.error);
        reject(
          new HistoryError(
            'app-server-error',
            typeof err?.message === 'string'
              ? err.message
              : `${agentName} app-server rejected history query`,
          ),
        );
        cleanup();
        return;
      }
      const parsed = parseThreadListResponse(response.result, agentName);
      if (!parsed.ok) {
        reject(new HistoryError('malformed-response', parsed.message));
        cleanup();
        return;
      }
      resolve(
        parsed.entries
          .filter((entry) => entry.cwd === options.cwd)
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          .slice(0, options.limit),
      );
      cleanup();
    });

    child.once('exit', (code) => {
      if (settled) return;
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      reject(
        new HistoryError(
          'spawn-failed',
          `${agentName} app-server exited before history response: ${code ?? 'signal'}${stderr ? `: ${stderr}` : ''}`,
        ),
      );
      cleanup();
    });

    try {
      child.stdin.write(`${JSON.stringify(initializeRequest())}\n`, 'utf8', (err?: Error | null) => {
        if (err) fail(err);
      });
    } catch (err) {
      fail(err);
    }
  });

  await waitForChildExit(child, 250);
  return result;
}

async function waitForChildExit(child: AppServerChild, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      resolve();
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
