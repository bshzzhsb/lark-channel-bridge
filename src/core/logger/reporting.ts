import { telemetry } from '../telemetry';
import { RESERVED_KEYS, sanitizeLogValue } from './redaction';
import type { LogContext, LogFields } from './types';

export function telemetryPayloadFromEntry(entry: Record<string, unknown>): {
  ctx: LogContext;
  fields: LogFields;
} {
  const ctx: LogContext = {};
  if (typeof entry.traceId === 'string') ctx.traceId = entry.traceId;
  if (typeof entry.chatId === 'string') ctx.chatId = entry.chatId;
  if (typeof entry.msgId === 'string') ctx.msgId = entry.msgId;

  // 保留字段由遥测事件和上下文承载，避免重复放入业务字段。
  const fields: LogFields = {};
  for (const [key, value] of Object.entries(entry)) {
    if (RESERVED_KEYS.has(key) || value === undefined) continue;
    fields[key] = value;
  }
  return { ctx, fields };
}

export function reportMetric(name: string, value: number, tags?: Record<string, string>): void {
  try {
    telemetry().recordMetric(name, value, sanitizeMetricTags(tags));
  } catch {
    /* never break runtime behavior */
  }
}

export function reportError(err: unknown, ctx?: Record<string, unknown>): void {
  try {
    telemetry().recordError(sanitizeTelemetryError(err), sanitizeTelemetryContext(ctx));
  } catch {
    /* never break runtime behavior */
  }
}

function sanitizeMetricTags(tags?: Record<string, string>): Record<string, string> | undefined {
  if (!tags) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags)) {
    const sanitized = sanitizeLogValue(key, value);
    out[key] = typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized);
  }
  return out;
}

function sanitizeTelemetryContext(ctx?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!ctx) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ctx)) {
    out[key] = sanitizeLogValue(key, value);
  }
  return out;
}

function sanitizeTelemetryError(err: unknown): unknown {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: sanitizeLogValue('err', err.message),
      ...(err.stack ? { stack: sanitizeLogValue('stack', err.stack) } : {}),
    };
  }
  return sanitizeLogValue('err', err);
}
