import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';

import { formatLocalTimestamp } from '../logger/format';
import { readDay, scan } from '../logger/reader';
import type { LogEntry } from '../logger/types';
import { openStats, tracked, writer } from './store';

async function syncLogs(db: DatabaseSync, dir: string) {
  const cursor = db.prepare('SELECT * FROM imports WHERE day=?');
  const save = db.prepare('INSERT OR REPLACE INTO imports(day,identity,size,modified,offset) VALUES(?,?,?,?,?)');
  const insert = writer(db);
  const names = await readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const name of names) {
    const day = /^bridge-(\d{8})\.jsonl$/.exec(name)?.[1];
    if (!day) continue;
    await readDay(dir, day, async file => {
      const last = cursor.get(day);
      if (last?.identity === file.id && last.size === file.size && last.modified === file.modified) return;
      const start = last?.identity === file.id && file.size > Number(last.size) ? Number(last.offset) : 0;
      const batch: [string, LogEntry][] = [];
      // 不在等待文件 I/O 时持有写锁。中途退出后可安全重放已提交的批次。
      function flush() {
        if (!batch.length) return;
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const [id, entry] of batch) insert(id, entry);
          db.exec('COMMIT');
          batch.length = 0;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      }
      const offset = await scan(file, start, (entry, position) => {
        if (!tracked(entry)) return;
        // 旧日志没有事件 ID，使用日期和位置区分内容完全相同的合法多次调用。
        const id = typeof entry.statsId === 'string' ? entry.statsId :
          createHash('sha256').update(`${day}:${position}:${JSON.stringify(entry)}`).digest('hex');
        batch.push([id, entry]);
        if (batch.length >= 256) flush();
      });
      flush();
      save.run(day, file.id, file.size, file.modified, offset);
    });
  }
}

export async function importHistory(dir: string) {
  const db = openStats(dir);
  try {
    await syncLogs(db, dir);
  } finally {
    db.close();
  }
}

export async function loadEvents(dir: string, from: number, until: number, visit: (entry: LogEntry) => void) {
  const db = openStats(dir);
  try {
    await syncLogs(db, dir);
    const rows = db.prepare(`SELECT occurred_ms, phase, event, level, terminal, model, duration_ms AS durationMs,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd, batch_size AS batchSize,
      active, waiting, issue_json FROM events WHERE occurred_ms >= ? AND occurred_ms < ? ORDER BY occurred_ms, rowid`);
    for (const { occurred_ms, issue_json, ...fields } of rows.iterate(from, until)) {
      visit({ ...fields, ts: formatLocalTimestamp(new Date(Number(occurred_ms))),
        ...(issue_json ? JSON.parse(String(issue_json)) : {}) });
    }
  } finally {
    db.close();
  }
}
