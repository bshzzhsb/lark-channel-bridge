import { open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { formatLocalDateKey } from './format';
import type { LoggerOptions } from './types';

export function logFileName(dateKey: string): string {
  return `bridge-${dateKey}.jsonl`;
}

/**
 * Read the tail of today's (and optionally yesterday's) log file.
 *
 * Returns up to `maxBytes` of complete JSON lines, oldest-first. If the
 * tail starts mid-line we drop the partial leader.
 */
export async function readLogTail(
  loggerOptions: LoggerOptions,
  opts: { maxBytes: number },
): Promise<string> {
  const dir = loggerOptions.logsDir;
  if (!dir) return '';
  const today = formatLocalDateKey(loggerOptions.now());
  const yesterday = new Date(loggerOptions.now().getTime() - 86_400_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');
  const todayPath = join(dir, logFileName(today));
  const yesterdayPath = join(dir, logFileName(yesterday));

  const tail = await readTail(todayPath, opts.maxBytes);
  if (tail.length >= opts.maxBytes / 2) return tail;

  // Top up from yesterday's file if today's is sparse.
  const remaining = opts.maxBytes - Buffer.byteLength(tail, 'utf8');
  const earlier = await readTail(yesterdayPath, remaining);
  return earlier + tail;
}

/**
 * Delete log files older than the retention window. Best-effort, called
 * on bridge startup. Returns the number of files removed.
 */
export async function removeExpiredLogs(loggerOptions: LoggerOptions): Promise<number> {
  const dir = loggerOptions.logsDir;
  if (!dir) return 0;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = loggerOptions.now().getTime() - loggerOptions.retentionDays * 86_400_000;
  let removed = 0;
  for (const name of entries) {
    const m = name.match(/^bridge-(\d{4})(\d{2})(\d{2})\.jsonl$/);
    if (!m) continue;
    const fileMs = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
    if (Number.isNaN(fileMs) || fileMs >= cutoff) continue;
    try {
      await rm(join(dir, name));
      removed++;
    } catch {
      /* skip */
    }
  }
  return removed;
}

async function readTail(path: string, maxBytes: number): Promise<string> {
  try {
    const st = await stat(path);
    const start = Math.max(0, st.size - maxBytes);
    const handle = await open(path, 'r');
    try {
      const buf = Buffer.alloc(st.size - start);
      await handle.read(buf, 0, buf.length, start);
      let content = buf.toString('utf8');
      if (start > 0) {
        const nl = content.indexOf('\n');
        if (nl !== -1) content = content.slice(nl + 1);
      }
      return content;
    } finally {
      await handle.close();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}
