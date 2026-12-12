import type { MeetingConfig } from '@/config/profile/schema';

import { type RawActivityItem, type VcRequestClient } from './api';
export type MeetingEventSourceKind = 'push' | 'poll';

export interface MeetingSessionStatus {
  meetingId: string;
  meetingNo: string;
  topic?: string;
  startedAt: string;
  /** Where in-meeting content is currently coming from. */
  source: MeetingEventSourceKind;
  transcriptLines: number;
  participants: number;
  /** Pushes/polls ingested — a quick health signal for the console. */
  ingested: number;
  /**
   * Count of raw activity items per `activity_event_type`, including types we
   * don't handle (prefixed `?`). This is what distinguishes "Feishu never sent
   * transcripts" from "it sent them and we failed to parse" — without it the
   * only symptom is a silent zero.
   */
  eventCounts: Record<string, number>;
  ended: boolean;
}

export interface MeetingSessionDeps {
  client: VcRequestClient;
  meetingId: string;
  meetingNo: string;
  topic?: string;
  config: MeetingConfig;
  /** Bot's own open_id, used to drop self-echo transcript lines. */
  botOpenId?: string;
  /** Chat that started this session — where IM answers go back to. */
  originChatId?: string;
  now?: () => number;
}

/**
 * Stable key for an activity item that carries no `event_id`. Built from the
 * type plus the identity-bearing fields of its items, so the same event
 * arriving over both lanes collapses to one.
 */
function contentDedupKey(item: RawActivityItem): string | undefined {
  const type = item.activity_event_type ?? (item as { event_type?: string }).event_type;
  if (!type) return undefined;
  const payload = item as Record<string, unknown>;
  const nested = (
    payload.payload && typeof payload.payload === 'object' ? payload.payload : {}
  ) as Record<string, unknown>;
  const arr = Object.entries({ ...payload, ...nested }).find(
    ([k, v]) => k.endsWith('_items') && Array.isArray(v),
  )?.[1] as unknown[] | undefined;
  if (!arr || arr.length === 0) return undefined;
  const parts = arr.map((entry) => {
    const it = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    // sentence_id / content identify a transcript line or chat message; the
    // timestamp disambiguates repeated identical text.
    return [
      it.sentence_id ?? it.message_id ?? '',
      it.content ?? it.text ?? '',
      it.start_time_ms ?? it.create_time ?? it.time ?? '',
      it.open_id ?? (it.sender as { open_id?: string } | undefined)?.open_id ?? '',
    ].join('|');
  });
  return `${type}#${parts.join('~')}`;
}

// 推送与轮询可能重复送达。没有事件 ID 时按内容去重，超限后淘汰最早的记录。
export function acceptActivity(seen: Set<string>, item: RawActivityItem): boolean {
  const key = item.event_id ?? contentDedupKey(item);
  if (!key) return true;
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > 5000) {
    for (const id of seen) {
      seen.delete(id);
      if (seen.size <= 4000) break;
    }
  }
  return true;
}
