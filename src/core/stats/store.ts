import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { publicEntry } from '../logger/reader';
import type { LogEntry } from '../logger/types';

// 每次升级只追加迁移。事件明细保留精确耗时，便于以后按模型或时间段重新聚合。
const migrations = [`
  CREATE TABLE events (
    id TEXT PRIMARY KEY NOT NULL, occurred_ms INTEGER NOT NULL,
    phase TEXT NOT NULL, event TEXT NOT NULL, level TEXT NOT NULL,
    terminal TEXT, model TEXT, duration_ms REAL,
    input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL,
    batch_size INTEGER, active INTEGER, waiting INTEGER,
    issue_json TEXT
  ) STRICT;
  CREATE INDEX events_time ON events(occurred_ms);
  CREATE TABLE imports (
    day TEXT PRIMARY KEY, identity TEXT NOT NULL, size INTEGER NOT NULL,
    modified REAL NOT NULL, offset INTEGER NOT NULL
  ) STRICT;
`];

export function openStats(dir: string) {
  const path = join(dirname(dir), 'stats.db');
  closeSync(openSync(path, 'a', 0o600));
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
    const version = () => Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version() > migrations.length) throw new Error('Unsupported stats schema');
    if (version() < migrations.length) {
      db.exec('BEGIN IMMEDIATE');
      // 取得写锁后重新读取版本，避免控制台和机器人同时初始化。
      for (let i = version(); i < migrations.length; i++) {
        db.exec(migrations[i]!);
        db.exec(`PRAGMA user_version=${i + 1}`);
      }
      db.exec('COMMIT');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function tracked({ phase, event, level }: LogEntry) {
  return level !== 'info' || phase === 'pool' || (phase === 'card' && event === 'final') ||
    (phase === 'agent' && event === 'usage') || (phase === 'flush' && event === 'start');
}

function metric(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function writer(db: DatabaseSync) {
  const insert = db.prepare(`INSERT INTO events
    (id, occurred_ms, phase, event, level, terminal, model, duration_ms, input_tokens,
     output_tokens, cost_usd, batch_size, active, waiting, issue_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`);
  return (id: string, entry: LogEntry) => {
    const { ts, phase, event, level, terminal, model } = entry;
    // 普通统计不保存日志正文。异常只保留面板需要的脱敏摘要。
    let issue = null;
    if (level !== 'info' || terminal === 'error' || terminal === 'idle_timeout') {
      const { traceId, err, message } = publicEntry(entry);
      issue = JSON.stringify({ traceId, err: typeof err === 'string' ? err.slice(0, 512) : undefined,
        message: typeof message === 'string' ? message.slice(0, 512) : undefined });
    }
    insert.run(id, Date.parse(ts), phase, event, level,
      typeof terminal === 'string' ? terminal : null, typeof model === 'string' ? String(publicEntry(entry).model) : null,
      metric(entry.durationMs), metric(entry.inputTokens), metric(entry.outputTokens), metric(entry.costUsd),
      metric(entry.batchSize), metric(entry.active), metric(entry.waiting), issue);
  };
}

export function liveStats(dir: string) {
  let db: DatabaseSync | undefined;
  let write: ReturnType<typeof writer> | undefined;
  let retry = 0;
  return {
    record(entry: LogEntry) {
      if (!tracked(entry)) return;
      // 同一 ID 同时写入 JSONL，数据库暂时不可用时由增量导入补齐。
      const id = randomUUID();
      entry.statsId = id;
      if (Date.now() < retry) return;
      try {
        db ??= openStats(dir);
        write ??= writer(db);
        write(id, entry);
      } catch {
        retry = Date.now() + 10000;
        console.warn('Statistics unavailable. Retrying later from local logs.');
      }
    },
    close() { db?.close(); },
  };
}
