import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeLogger, configureLogger, log } from '@/core/logger';
import { logFileName } from '@/core/logger/files';
import { formatLocalDateKey, formatLocalTimestamp } from '@/core/logger/format';
import { importHistory } from '@/core/stats/history';
import { openStats } from '@/core/stats/store';
import { readLogs } from '@/ui/monitor/logs';
import { readStats } from '@/ui/monitor/stats';

const now = new Date(2026, 11, 12, 13, 15);
let dir: string;
let today: string;

function line(phase: string, event: string, fields: Record<string, unknown> = {}, date = now) {
  return JSON.stringify({ ts: formatLocalTimestamp(date), level: 'info', phase, event, ...fields }) + '\n';
}

beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'monitor-')), 'logs');
  await mkdir(dir);
  today = join(dir, logFileName(formatLocalDateKey(now)));
});

afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }));

describe('profile statistics', () => {
  it('counts final states once, reports latency only from measured runs and sums reported usage', async () => {
    await writeFile(today, [
      line('flush', 'start', { batchSize: 3 }),
      line('card', 'transition', { terminal: 'done' }),
      line('card', 'final', { terminal: 'done', durationMs: 1500, model: 'model-x' }),
      line('agent', 'usage', { inputTokens: 300, outputTokens: 12, costUsd: 0.01 }),
      line('agent', 'usage', { inputTokens: 200, outputTokens: '[REDACTED]' }),
      line('card', 'final', { terminal: 'error', durationMs: 500 }),
      line('card', 'final', { terminal: 'idle_timeout' }),
      line('card', 'final', { terminal: 'interrupted' }),
      line('pool', 'wait', { active: 2, waiting: 3 }),
      line('pool', 'released', { active: 1 }),
      line('sdk', 'fail', { level: 'error', secret: 'hidden', preview: 'private', meta: { api_key: 'private' } }),
    ].join(''));
    const result = await readStats(dir, '24h', now);
    expect(result).toMatchObject({
      runs: 4, messages: 3, done: 1, error: 1, interrupted: 1, idle_timeout: 1,
      avgMs: 1000, p95Ms: 1500, timedRuns: 2, peakActive: 2, peakWaiting: 3,
      models: [{ name: 'model-x', runs: 1 }], input: 500, output: 12, costUsd: 0.01,
    });
    expect(result.recent[0]).toMatchObject({ event: 'fail', phase: 'sdk' });
    for (const key of ['secret', 'preview', 'meta']) expect(result.recent[0]).not.toHaveProperty(key);
    expect(result.points).toHaveLength(24);
    expect(result.points.at(-1)).toMatchObject({ runs: 4, input: 500, output: 12 });
  });

  it('distinguishes missing samples, true zeros and the three time windows', async () => {
    const before = new Date(2026, 11, 5, 13);
    await writeFile(join(dir, logFileName(formatLocalDateKey(before))), line('card', 'final', { terminal: 'done' }, before));
    await writeFile(today, line('agent', 'usage', { inputTokens: '[REDACTED]', outputTokens: 0 }));
    expect(await readStats(dir, '7d', now)).toMatchObject({ runs: 0, avgMs: null, input: null, output: 0 });
    const month = await readStats(dir, '30d', now);
    expect(month.runs).toBe(1);
    expect(month.points).toHaveLength(30);
    await expect(readStats(dir, 'all', now)).rejects.toMatchObject({ status: 400 });
  });

  it('handles concurrent refreshes, partial appends, replacement, truncation and expiry', async () => {
    const done = line('card', 'final', { terminal: 'done' });
    const stats = () => readStats(dir, '24h', now);
    await writeFile(today, done + done.slice(0, -1));
    expect((await stats()).runs).toBe(1);
    await appendFile(today, '\n' + done);
    const results = await Promise.all([stats(), stats(), stats()]);
    expect(results.map((r) => r.runs)).toEqual([3, 3, 3]);
    await writeFile(today, done);
    expect((await stats()).runs).toBe(3);
    await rename(today, today + '.old');
    await writeFile(today, line('card', 'final', { terminal: 'error' }));
    expect(await stats()).toMatchObject({ done: 3, error: 1 });
    await rm(today);
    expect((await stats()).runs).toBe(4);
  });

  it('writes live events before import and deduplicates log replay after a restart', async () => {
    configureLogger({ logsDir: dir, statistics: true, now: () => now });
    try {
      log.info('agent', 'usage', { inputTokens: 123, outputTokens: 7 });
    } finally {
      await closeLogger();
    }
    const db = openStats(dir);
    try {
      expect(db.prepare('SELECT input_tokens FROM events').all()).toEqual([{ input_tokens: 123 }]);
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
    } finally {
      db.close();
    }
    await importHistory(dir);
    await importHistory(dir);
    await rm(dir, { recursive: true });
    expect(await readStats(dir, '24h', now)).toMatchObject({ input: 123, output: 7 });
  });

  it('keeps logging during database failure and backfills once storage recovers', async () => {
    const path = join(dir, '..', 'stats.db');
    await mkdir(path);
    configureLogger({ logsDir: dir, statistics: true, now: () => now });
    try {
      log.info('agent', 'usage', { inputTokens: 77 });
    } finally {
      await closeLogger();
    }
    expect((await readStats(dir, '24h', now)).input).toBe(77);
    await rm(path, { recursive: true });
    await importHistory(dir);
    await rm(today);
    expect((await readStats(dir, '24h', now)).input).toBe(77);
  });
});

describe('profile log reader', () => {
  const read = (params: Record<string, string> = {}) => readLogs(dir, new URLSearchParams(params), now);

  it('continues at a complete byte boundary across malformed, multibyte and half-written lines', async () => {
    expect((await read()).entries).toEqual([]);
    const part = Buffer.from(line('test', 'next', { text: '测试', token: 'private', chatId: 'oc_123456789' }));
    const at = part.indexOf('测') + 1;
    await writeFile(today, Buffer.concat([Buffer.from('oops\n' + line('test', 'first')), part.subarray(0, at)]));
    const tail = await read();
    expect(tail.entries.map((e) => e.event)).toEqual(['first']);
    await appendFile(today, part.subarray(at));
    const delta = await read({ cursor: tail.cursor });
    expect(delta.entries).toMatchObject([{ event: 'next', text: '测试', token: '[REDACTED]', chatId: '...456789' }]);
    expect((await read({ cursor: delta.cursor })).entries).toEqual([]);
  });

  it('follows midnight rotation and filters a single day by trace or timestamp', async () => {
    const yesterday = new Date(2026, 11, 11, 23, 59);
    const path = join(dir, logFileName(formatLocalDateKey(yesterday)));
    await writeFile(path, line('test', 'before', { traceId: 'abc' }, yesterday));
    const prior = await readLogs(dir, new URLSearchParams(), yesterday);
    await appendFile(path, line('test', 'last', {}, yesterday));
    await writeFile(today, line('test', 'after'));
    const delta = await read({ cursor: prior.cursor });
    expect(delta.entries.map((e) => e.event)).toEqual(['last', 'after']);
    expect((await read({ cursor: delta.cursor })).entries).toEqual([]);
    const filtered = await read({ date: '20261211', trace: 'abc' });
    expect(filtered.entries.map((e) => e.event)).toEqual(['before']);
    expect((await read({ date: '20261212', at: formatLocalTimestamp(now) })).entries).toHaveLength(1);
    await expect(read({ date: '../logs' })).rejects.toMatchObject({ status: 400 });
  });

  it('caps tail responses but can still find an earlier trace', async () => {
    await writeFile(today, line('test', 'old', { traceId: 'abc' }) + line('test', 'new').repeat(1100));
    const batch = await read();
    expect(batch.truncated).toBe(true);
    expect(batch.entries).toHaveLength(1000);
    expect((await read({ trace: 'abc', date: '20261212' })).entries[0]?.event).toBe('old');
  });
});
