import { normalizeSessionPreview } from '../preview';
import type { ThreadHistoryEntry, ThreadListOptions } from './types';

export function initializeRequest() {
  return {
    method: 'initialize',
    id: 1,
    params: {
      clientInfo: {
        name: 'lark-channel-bridge',
        title: 'Lark Channel Bridge',
        version: '0.2.3',
      },
      capabilities: null,
    },
  };
}

export function listRequest(options: ThreadListOptions) {
  return {
    method: 'thread/list',
    id: 2,
    params: {
      limit: options.limit,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      archived: false,
      cwd: options.cwd,
      useStateDbOnly: options.useStateDbOnly ?? true,
      sourceKinds: options.sourceKinds,
    },
  };
}

export function parseThreadListResponse(
  input: unknown,
  agentName: string,
): { ok: true; entries: ThreadHistoryEntry[] } | { ok: false; message: string } {
  const raw = recordValue(input);
  if (!raw || !Array.isArray(raw.data)) {
    return {
      ok: false,
      message: `${agentName} app-server returned malformed thread/list response`,
    };
  }
  return {
    ok: true,
    entries: raw.data
      .map(normalizeThread)
      .filter((entry): entry is ThreadHistoryEntry => Boolean(entry)),
  };
}

function normalizeThread(input: unknown): ThreadHistoryEntry | undefined {
  const raw = recordValue(input);
  if (!raw) return undefined;
  const threadId = stringValue(raw.id);
  const cwd = stringValue(raw.cwd);
  if (!threadId || !cwd) return undefined;
  const createdAt = numberValue(raw.createdAt);
  const updatedAt = numberValue(raw.updatedAt);
  return {
    threadId,
    ...(stringValue(raw.sessionId) ? { sessionId: stringValue(raw.sessionId) } : {}),
    preview: normalizeSessionPreview(stringValue(raw.preview) ?? '') || '(空会话)',
    cwd,
    createdAtMs: Math.round((createdAt ?? 0) * 1000),
    updatedAtMs: Math.round((updatedAt ?? 0) * 1000),
    source: sourceValue(raw.source),
    ...(stringValue(raw.name) ? { name: stringValue(raw.name) } : {}),
  };
}

function sourceValue(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') return JSON.stringify(input);
  return 'unknown';
}

function stringValue(input: unknown): string | undefined {
  return typeof input === 'string' ? input : undefined;
}

function numberValue(input: unknown): number | undefined {
  return typeof input === 'number' && Number.isFinite(input) ? input : undefined;
}

export function recordValue(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
