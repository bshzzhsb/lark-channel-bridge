import { localDay, publicEntry, readDay, scan } from '../../core/logger/reader';
import { loadEvents } from '../../core/stats/history';
import { HttpError } from '../http';
import type { LogEntry, Overview, TrendPoint } from './types';

function bucket() {
  return {
    done: 0, error: 0, interrupted: 0, idle_timeout: 0, messages: 0,
    input: null as number | null, output: null as number | null, costUsd: null as number | null,
    peakActive: null as number | null, peakWaiting: null as number | null,
    durations: [] as number[], models: new Map<string, number>(), recent: [] as LogEntry[],
  };
}
type Bucket = ReturnType<typeof bucket>;

function sum(current: number | null, value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? (current ?? 0) + value : current;
}

function peak(current: number | null, value: unknown) {
  return typeof value === 'number' && value >= 0 ? Math.max(current ?? 0, value) : current;
}

function addModel(target: Bucket, name: string, runs: number) {
  target.models.set(name, (target.models.get(name) ?? 0) + runs);
}

function record(target: Bucket, entry: LogEntry) {
  const { phase, event, terminal } = entry;
  let problem = entry.level !== 'info';
  if (phase === 'card' && event === 'final' &&
      (terminal === 'done' || terminal === 'error' || terminal === 'interrupted' || terminal === 'idle_timeout')) {
    // 只统计终态，流式 transition 及中间警告不计作独立请求。
    target[terminal]++;
    problem ||= terminal === 'error' || terminal === 'idle_timeout';
    if (typeof entry.durationMs === 'number' && entry.durationMs >= 0) target.durations.push(entry.durationMs);
    if (typeof entry.model === 'string' && entry.model) addModel(target, String(publicEntry(entry).model), 1);
  } else if (phase === 'agent' && event === 'usage') {
    target.input = sum(target.input, entry.inputTokens);
    target.output = sum(target.output, entry.outputTokens);
    target.costUsd = sum(target.costUsd, entry.costUsd);
  } else if (phase === 'pool') {
    target.peakActive = peak(target.peakActive, entry.active);
    target.peakWaiting = peak(target.peakWaiting, entry.waiting);
  } else if (phase === 'flush' && event === 'start') {
    target.messages += sum(null, entry.batchSize) ?? 0;
  }
  if (problem) {
    target.recent.push(publicEntry(entry));
    if (target.recent.length > 5) target.recent.shift();
  }
}

function combine(target: Bucket, source: Bucket) {
  for (const key of ['done', 'error', 'idle_timeout', 'interrupted', 'messages'] as const) target[key] += source[key];
  for (const key of ['input', 'output', 'costUsd'] as const) target[key] = sum(target[key], source[key]);
  target.peakActive = peak(target.peakActive, source.peakActive);
  target.peakWaiting = peak(target.peakWaiting, source.peakWaiting);
  for (const ms of source.durations) target.durations.push(ms);
  for (const [model, count] of source.models) addModel(target, model, count);
  target.recent = [...target.recent, ...source.recent].slice(-5);
}

function runs(data: Bucket) {
  return data.done + data.error + data.idle_timeout + data.interrupted;
}

export async function readStats(dir: string, period: string, now = new Date()): Promise<Overview> {
  if (period !== '24h' && period !== '7d' && period !== '30d') throw new HttpError(400, 'invalid period');
  const total = bucket();
  const points: TrendPoint[] = [];
  const addPoint = (label: string, data: Bucket) => {
    combine(total, data);
    points.push({ label, runs: runs(data), input: data.input, output: data.output });
  };

  const hourly = period === '24h';
  const count = hourly ? 24 : period === '7d' ? 7 : 30;
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  const hour = 3600000;
  const until = hourly ? (Math.floor(now.getTime() / hour) + 1) * hour : next.getTime();
  const slices = new Map<string, Bucket>();
  const key = (date: Date) => hourly ? String(Math.floor(date.getTime() / hour)) : localDay(date);
  const dates = Array.from({ length: count }, (_, index) => {
    const date = new Date(until);
    if (hourly) date.setTime(until - (count - index) * hour);
    else date.setDate(date.getDate() - count + index);
    slices.set(key(date), bucket());
    return date;
  });
  const collect = (entry: LogEntry) => {
    const slice = slices.get(key(new Date(entry.ts)));
    if (slice) record(slice, entry);
  };
  try {
    await loadEvents(dir, dates[0]!.getTime(), until, collect);
  } catch {
    // 数据库损坏或只读时从现存日志降级重算，避免半次查询重复累加。
    for (const id of slices.keys()) slices.set(id, bucket());
    for (const day of new Set(dates.map(date => localDay(date)))) {
      await readDay(dir, day, file => scan(file, 0, collect));
    }
  }
  for (const date of dates) {
    const day = localDay(date);
    addPoint(hourly ? `${String(date.getHours()).padStart(2, '0')}:00` :
      `${day.slice(4, 6)}/${day.slice(6)}`, slices.get(key(date))!);
  }

  const { durations, models, recent, ...counts } = total;
  durations.sort((a, b) => a - b);
  return {
    ...counts, points, runs: runs(total), timedRuns: durations.length,
    avgMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    models: [...models].map(([name, count]) => ({ name, runs: count })).sort((a, b) => b.runs - a.runs),
    recent: recent.reverse(),
  };
}
