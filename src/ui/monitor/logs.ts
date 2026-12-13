import { localDay, publicEntry, readDay, scan } from '../../core/logger/reader';
import { HttpError } from '../http';
import type { LogBatch, LogEntry } from './types';

const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 1000;

// 默认追踪最近两天的尾部。指定日期时按天回看，可按 traceId 查找被其他事件挤出尾部的记录。
export async function readLogs(dir: string, params: URLSearchParams, now = new Date()): Promise<LogBatch> {
  const day = params.get('date');
  const trace = params.get('trace');
  const at = params.get('at');
  const cursor = params.get('cursor');
  const today = localDay(now);
  if (day !== null && (!/^\d{8}$/.test(day) || day < localDay(now, 29) || day > today)) {
    throw new HttpError(400, 'invalid log date');
  }
  if (trace && trace.length > 128) throw new HttpError(400, 'invalid trace');
  const previous = localDay(now, 1);
  const entries: LogEntry[] = [];
  let truncated = false;
  let next = '';
  const dates = day ? [day] : [previous, today];

  for (const date of dates) {
    if (cursor?.startsWith(today + '-') && date === previous) continue;
    await readDay(dir, date, async (snapshot) => {
      const { id, size } = snapshot;
      const from = cursor?.startsWith(id + ':') ? Number(cursor.slice(id.length + 1)) : 0;
      let start = Number.isSafeInteger(from) && from >= 0 && from <= size ? from : 0;
      if (!trace && !at && size - start > MAX_BYTES) {
        start = size - MAX_BYTES;
        truncated = true;
      }
      const offset = await scan(snapshot, start, (entry) => {
        if ((trace && entry.traceId !== trace) || (at && entry.ts !== at)) return;
        entries.push(entry);
        if (entries.length > MAX_ROWS) {
          entries.shift();
          truncated = true;
        }
      });
      next = `${id}:${offset}`;
    });
  }
  return { entries: entries.map(publicEntry), cursor: next, truncated };
}
