import { type FileHandle, open } from 'node:fs/promises';
import { join } from 'node:path';

import { logFileName } from './files';
import { formatLocalDateKey } from './format';
import { sanitizeLogEntry } from './redaction';
import type { LogEntry } from './types';

export function localDay(now: Date, daysAgo = 0) {
  const date = new Date(now);
  date.setDate(date.getDate() - daysAgo);
  return formatLocalDateKey(date);
}

export interface Snapshot {
  file: FileHandle;
  id: string;
  size: number;
  modified: number;
}

export async function readDay<T>(dir: string, day: string, read: (snapshot: Snapshot) => Promise<T>) {
  let file: FileHandle;
  try {
    file = await open(join(dir, logFileName(day)), 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    const { ino, size, mtimeMs, birthtimeMs } = await file.stat();
    return await read({ file, id: `${day}-${ino}-${Math.trunc(birthtimeMs)}`, size, modified: mtimeMs });
  } finally {
    await file.close();
  }
}

function parseLine(line: Buffer): LogEntry | undefined {
  try {
    const item = JSON.parse(line.toString('utf8'));
    if (!item || typeof item.ts !== 'string' || !Number.isFinite(Date.parse(item.ts)) ||
        !['info', 'warn', 'error'].includes(item.level) ||
        typeof item.phase !== 'string' || typeof item.event !== 'string' ||
        (item.traceId !== undefined && typeof item.traceId !== 'string')) return;
    return item;
  } catch {
    // 某条旧记录损坏时仍能读取后续完整记录。
    return;
  }
}

// 日志面板、异常摘要和下载只使用二次脱敏后的内容，原始记录不传给浏览器。
export function publicEntry(entry: LogEntry) {
  // 本地排障日志可能含有消息预览或 SDK 序列化参数，不应随面板和下载导出。
  return sanitizeLogEntry(entry, { redactIds: true, redactPayloads: true }) as LogEntry;
}

// 用字节偏移追踪追加写入。仅提交到最后一个换行符，避免拆开 UTF-8 字符或丢掉半行。
export async function scan(snapshot: Snapshot, start: number, visit: (entry: LogEntry, offset: number) => void) {
  const { file, size } = snapshot;
  const chunk = Buffer.alloc(64 * 1024);
  let offset = start;
  let complete = start;
  let carry: Buffer = Buffer.alloc(0);
  // 截取尾部时首行可能不完整，不把嵌套对象的片段当成新事件。
  let skip = false;
  if (start > 0 && start < size) {
    await file.read(chunk, 0, 1, start - 1);
    skip = chunk[0] !== 10;
  }
  while (offset < size) {
    const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - offset), offset);
    if (!bytesRead) break;
    let pos = 0;
    const data = chunk.subarray(0, bytesRead);
    for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, pos)) {
      const part = data.subarray(pos, end);
      if (!skip) {
        const entry = parseLine(carry.length ? Buffer.concat([carry, part]) : part);
        if (entry) visit(entry, complete);
      }
      carry = Buffer.alloc(0);
      skip = false;
      pos = end + 1;
      complete = offset + pos;
    }
    if (!skip) {
      carry = Buffer.concat([carry, data.subarray(pos)]);
      if (carry.length > 512 * 1024) skip = true;
    }
    offset += bytesRead;
  }
  return complete;
}
