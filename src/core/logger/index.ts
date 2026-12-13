import { AsyncLocalStorage } from 'node:async_hooks';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';

import { liveStats } from '../stats/store';
import { telemetry } from '../telemetry';
import { logFileName, readLogTail, removeExpiredLogs } from './files';
import {
  formatLocalDateKey,
  formatLocalTimestamp,
  formatStdout,
  STDOUT_INFO_ALLOWLIST,
} from './format';
import {
  EXTERNAL_SANITIZE,
  LOCAL_LOG_SANITIZE,
  RESERVED_KEYS,
  sanitizeLogEntry,
  sanitizeLogValue,
} from './redaction';
import { telemetryPayloadFromEntry } from './reporting';
import type { Level, LogContext, LogEntry, LogFields, LoggerOptions } from './types';

export type { Level, LogContext, LogFields, LoggerOptions } from './types';
export { sanitizeLogsForDoctor, redactDiagnosticText } from './redaction';
export { reportMetric, reportError } from './reporting';

const DEFAULT_RETENTION_DAYS = Math.max(1, Number(process.env.LARK_CHANNEL_LOG_DAYS ?? 30) || 30);

let loggerOptions: LoggerOptions = {
  retentionDays: DEFAULT_RETENTION_DAYS,
  now: () => new Date(),
};

/**
 * Structured logger.
 *
 * Two destinations on every call:
 *  1. JSON line into the active profile logs directory — the durable
 *     record `/doctor` greps over.
 *  2. Compact human-readable line on stdout/stderr — for live tailing in dev.
 *
 * Per-message context (traceId, chatId, msgId) is propagated automatically
 * via AsyncLocalStorage; call `withTrace()` once at the entry point and any
 * downstream `log.*` calls pick up the same fields.
 */

const als = new AsyncLocalStorage<LogContext>();

let stats: ReturnType<typeof liveStats> | undefined;
let stream: WriteStream | null = null;
let currentDate = '';

function todayKey(): string {
  return formatLocalDateKey(loggerOptions.now());
}

function logsDir(): string | undefined {
  return loggerOptions.logsDir;
}

function getStream(): WriteStream | null {
  const dir = logsDir();
  if (!dir) return null;
  const today = todayKey();
  if (stream && currentDate === today) return stream;
  if (stream) {
    try {
      stream.end();
    } catch {
      /* noop */
    }
  }
  try {
    mkdirSync(dir, { recursive: true });
    stream = createWriteStream(join(dir, logFileName(today)), { flags: 'a' });
    currentDate = today;
    return stream;
  } catch {
    return null;
  }
}

function emit(level: Level, phase: string, event: string, fields: LogFields = {}): void {
  const ctx = als.getStore() ?? {};
  const entry = sanitizeLogEntry(
    {
      ts: formatLocalTimestamp(loggerOptions.now()),
      level,
      phase,
      event,
      ...ctx,
    },
    LOCAL_LOG_SANITIZE,
  );
  for (const [k, v] of Object.entries(fields)) {
    if (RESERVED_KEYS.has(k)) {
      entry[`_${k}`] = sanitizeLogValue(`_${k}`, v, LOCAL_LOG_SANITIZE);
    } else {
      entry[k] = sanitizeLogValue(k, v, LOCAL_LOG_SANITIZE);
    }
  }

  // 外发前再次脱敏，保留本地日志中排查问题所需的标识。
  const externalEntry = sanitizeLogEntry(entry, EXTERNAL_SANITIZE);
  const telemetrySafe = telemetryPayloadFromEntry(externalEntry);

  const s = getStream();
  if (s) {
    try {
      stats?.record(entry as LogEntry);
      s.write(`${JSON.stringify(entry)}\n`);
    } catch {
      /* swallow disk errors — logging should never crash the bot */
    }
  }

  try {
    telemetry().emit({
      level,
      phase,
      event,
      fields: telemetrySafe.fields,
      ctx: telemetrySafe.ctx,
      ts: String(entry.ts),
    });
  } catch {
    /* never break logging */
  }
  if (level === 'error') {
    try {
      telemetry().recordError(telemetrySafe.fields.err ?? `${phase}.${event}`, {
        phase,
        event,
        ...telemetrySafe.ctx,
        ...telemetrySafe.fields,
      });
    } catch {
      /* never break logging */
    }
  }

  // Stdout is the user-facing tail: warns, errors, and a curated list
  // of info events (WS lifecycle, message intake, run final). The full
  // detail always lives in the file regardless.
  const showOnStdout = level !== 'info' || STDOUT_INFO_ALLOWLIST.has(`${phase}.${event}`);
  if (!showOnStdout) return;

  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  fn(formatStdout(level, phase, event, telemetrySafe.ctx, telemetrySafe.fields));
}

export const log = {
  info(phase: string, event: string, fields?: LogFields): void {
    emit('info', phase, event, fields);
  },
  warn(phase: string, event: string, fields?: LogFields): void {
    emit('warn', phase, event, fields);
  },
  fail(phase: string, err: unknown, fields?: LogFields): void {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    // Axios errors carry the Feishu API response at err.response.data — that's
    // where { code, msg, ... } lives. Surface it explicitly so log.fail
    // captures the *actual* server-side reason, not just "status code 400".
    const apiData = (err as { response?: { data?: unknown } })?.response?.data;
    const apiStatus = (err as { response?: { status?: unknown } })?.response?.status;
    emit('error', phase, 'fail', {
      ...fields,
      err: message,
      apiStatus,
      apiData,
      stack,
    });
  },
};

export function configureLogger(opts: Partial<LoggerOptions> & { statistics?: boolean }): void {
  if (stream) {
    try {
      stream.end();
    } catch {
      /* noop */
    }
  }
  stats?.close();
  stats = opts.statistics && opts.logsDir ? liveStats(opts.logsDir) : undefined;
  stream = null;
  currentDate = '';
  loggerOptions = {
    ...(opts.logsDir !== undefined ? { logsDir: opts.logsDir } : { logsDir: loggerOptions.logsDir }),
    retentionDays: Math.max(1, opts.retentionDays ?? loggerOptions.retentionDays),
    now: opts.now ?? loggerOptions.now,
  };
}

export async function closeLogger(): Promise<void> {
  stats?.close();
  stats = undefined;
  const s = stream;
  if (!s) return;
  stream = null;
  currentDate = '';
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    s.once('error', done);
    if (s.closed || s.destroyed) {
      done();
      return;
    }
    s.end(done);
  });
}

export function getLoggerConfig(): LoggerOptions {
  return { ...loggerOptions };
}

export async function flushLogger(): Promise<void> {
  const s = stream;
  if (!s) return;
  await new Promise<void>((resolve) => {
    s.write('', () => resolve());
  });
}

/**
 * Run `fn` inside a logging context. All `log.*` calls inside (including
 * across awaits) pick up `traceId` / `chatId` / `msgId` automatically.
 */
export function withTrace<T>(ctx: LogContext, fn: () => Promise<T>): Promise<T> {
  const traceId = ctx.traceId ?? newTraceId();
  return als.run({ ...ctx, traceId }, fn);
}

export function newTraceId(): string {
  // Short, easy-to-grep, base36 random.
  return Math.random().toString(36).slice(2, 10);
}

export function currentTraceId(): string | undefined {
  return als.getStore()?.traceId;
}

export function readRecentLogs(opts: { maxBytes: number }) {
  return readLogTail(loggerOptions, opts);
}

export async function gcOldLogs(): Promise<number> {
  const removed = await removeExpiredLogs(loggerOptions);
  if (removed > 0) log.info('logger', 'gc', { removed, retentionDays: loggerOptions.retentionDays });
  return removed;
}
