import type { LogEntry } from '../../core/logger/types';

export type { LogEntry };

export type Period = '24h' | '7d' | '30d';

export interface LogBatch {
  entries: LogEntry[];
  cursor: string;
  truncated: boolean;
}

export interface TrendPoint {
  label: string;
  runs: number;
  input: number | null;
  output: number | null;
}

export interface Overview {
  points: TrendPoint[];
  runs: number;
  done: number;
  error: number;
  idle_timeout: number;
  interrupted: number;
  messages: number;
  input: number | null;
  output: number | null;
  costUsd: number | null;
  avgMs: number | null;
  p95Ms: number | null;
  timedRuns: number;
  peakActive: number | null;
  peakWaiting: number | null;
  models: { name: string; runs: number }[];
  recent: LogEntry[];
}
