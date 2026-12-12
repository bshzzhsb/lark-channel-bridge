export interface LoggerOptions {
  logsDir?: string;
  retentionDays: number;
  now: () => Date;
}

export interface LogContext {
  traceId?: string;
  chatId?: string;
  msgId?: string;
}

export type Level = 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;
