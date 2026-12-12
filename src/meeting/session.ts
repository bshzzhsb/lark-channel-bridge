import type { MeetingConfig } from '@/config/profile/schema';
import { log } from '@/core/logger';

import {
  fetchMeetingEvents,
  leaveMeeting,
  type RawActivityItem,
  sendMeetingText,
  type VcRequestClient,
} from './api';
import {
  acceptActivity,
  type MeetingEventSourceKind,
  type MeetingSessionDeps,
  type MeetingSessionStatus,
} from './session-events';
import { type MeetingEvent, type TranscriptEvent, unpackActivity } from './types';

export {
  type MeetingEventSourceKind,
  type MeetingSessionStatus,
  type MeetingSessionDeps,
} from './session-events';

/**
 * One live meeting. Owns the transcript buffer, de-duplication and the
 * end-of-life cleanup for a single meeting; the manager owns routing across
 * meetings. Deliberately has no knowledge of the agent — the orchestrator
 * subscribes via {@link on}.
 */
export class MeetingSession {
  readonly meetingId: string;
  readonly meetingNo: string;
  readonly topic?: string;
  readonly startedAt: string;
  readonly originChatId?: string;

  private readonly client: VcRequestClient;
  private readonly config: MeetingConfig;
  private readonly botOpenId?: string;
  private readonly now: () => number;

  /** Rolling transcript kept structurally so a re-sent sentence replaces in place. */
  private transcript: { sentenceId: string; speaker: string; text: string }[] = [];
  /** sentence_id → latest text, so a re-sent sentence overwrites rather than appends. */
  private sentences = new Map<string, string>();
  /** event_id of already-ingested activity items (push replay / poll overlap). */
  private seenEvents = new Set<string>();
  /** Pending debounce timers when `stabilizeMs > 0`. */
  private pending = new Map<string, ReturnType<typeof setTimeout>>();
  private handlers = new Map<string, Set<(e: MeetingEvent) => void>>();
  private participantIds = new Set<string>();

  private source: MeetingEventSourceKind = 'poll';
  private ingested = 0;
  private eventCounts: Record<string, number> = {};
  private cursor?: string;
  private poller?: ReturnType<typeof setTimeout>;
  private idleRounds = 0;
  private stopped = false;
  private leaving = false;
  ended = false;

  constructor(deps: MeetingSessionDeps) {
    this.client = deps.client;
    this.meetingId = deps.meetingId;
    this.meetingNo = deps.meetingNo;
    if (deps.topic) this.topic = deps.topic;
    this.config = deps.config;
    if (deps.botOpenId) this.botOpenId = deps.botOpenId;
    if (deps.originChatId) this.originChatId = deps.originChatId;
    this.now = deps.now ?? (() => Date.now());
    this.startedAt = new Date(this.now()).toISOString();
  }

  status(): MeetingSessionStatus {
    return {
      meetingId: this.meetingId,
      meetingNo: this.meetingNo,
      ...(this.topic ? { topic: this.topic } : {}),
      startedAt: this.startedAt,
      source: this.source,
      transcriptLines: this.transcript.length,
      participants: this.participantIds.size,
      ingested: this.ingested,
      eventCounts: { ...this.eventCounts },
      ended: this.ended,
    };
  }

  /** Subscribe to a normalized event kind. Multiple handlers per kind. */
  on(kind: MeetingEvent['kind'], handler: (e: MeetingEvent) => void): () => void {
    let set = this.handlers.get(kind);
    if (!set) this.handlers.set(kind, (set = new Set()));
    set.add(handler);
    return () => set!.delete(handler);
  }

  /** Latest transcript as `说话人: 内容` lines, oldest first — agent context. */
  recentTranscript(limit?: number): string[] {
    const slice =
      !limit || limit >= this.transcript.length ? this.transcript : this.transcript.slice(-limit);
    return slice.map((l) => `${l.speaker}: ${l.text}`);
  }

  /**
   * Events are arriving via push. Polling was the primary lane until now; keep
   * both and every event is delivered twice, so hand over and stop the poller.
   * The push lane is what the protocol intends for TAT; `bots/events` stays
   * available for an explicit gap-fill.
   */
  markPushActive(): void {
    if (this.source === 'push') return;
    this.source = 'push';
    if (this.poller) {
      this.stopPolling();
      log.info('meeting', 'poll-stopped-push-active', { meetingId: this.meetingId });
    }
  }

  /**
   * Ingest one raw activity item. Idempotent per `event_id`, so replayed pushes
   * and poll/push overlap during gap-fill collapse to one delivery.
   */
  ingest(item: RawActivityItem): void {
    if (this.ended) return;
    if (!acceptActivity(this.seenEvents, item)) return;

    this.ingested += 1;
    const rawType =
      item.activity_event_type ?? (item as { event_type?: string }).event_type ?? 'unknown';
    const events = unpackActivity(item, this.botOpenId);
    // An item that yields nothing is either an unhandled type or a shape we
    // failed to read; mark it with `?` so the console shows it instead of
    // silently dropping it.
    const key = events.length === 0 ? `?${rawType}` : rawType;
    this.eventCounts[key] = (this.eventCounts[key] ?? 0) + 1;
    if (events.length === 0) {
      log.warn('meeting', 'activity-unparsed', {
        meetingId: this.meetingId,
        type: rawType,
        keys: Object.keys(item).join(','),
      });
    }
    for (const event of events) {
      this.handle(event);
    }
  }

  private handle(event: MeetingEvent): void {
    if (event.kind === 'transcript') {
      this.handleTranscript(event);
      return;
    }
    if (event.kind === 'participant') {
      const id = event.user.id;
      if (id) {
        if (event.action === 'joined') this.participantIds.add(id);
        else this.participantIds.delete(id);
      }
    }
    this.emit(event);
  }

  private handleTranscript(event: TranscriptEvent): void {
    // The bot's own speech comes back through the meeting's transcription; not
    // filtering it here would let "answer whatever you hear" self-trigger.
    if (event.selfEcho) return;
    if (this.sentences.get(event.sentenceId) === event.text) return; // exact repeat
    this.sentences.set(event.sentenceId, event.text);

    const stabilizeMs = this.config.transcript.stabilizeMs;
    if (stabilizeMs <= 0) {
      this.commitTranscript(event);
      return;
    }
    // Debounce: a sentence is "final" once it stops growing for stabilizeMs.
    const prior = this.pending.get(event.sentenceId);
    if (prior) clearTimeout(prior);
    this.pending.set(
      event.sentenceId,
      setTimeout(() => {
        this.pending.delete(event.sentenceId);
        this.commitTranscript(event);
      }, stabilizeMs),
    );
  }

  /** Append (or replace) the sentence in the rolling buffer, then fan out. */
  private commitTranscript(event: TranscriptEvent): void {
    const line = {
      sentenceId: event.sentenceId,
      speaker: event.speaker.name ?? event.speaker.id ?? '?',
      text: event.text,
    };
    // Same sentence growing -> replace in place, so the buffer holds one entry
    // per sentence instead of every intermediate prefix.
    const idx = this.transcript.findIndex((l) => l.sentenceId === event.sentenceId);
    if (idx >= 0) this.transcript[idx] = line;
    else this.transcript.push(line);
    const keep = this.config.transcript.keep;
    if (this.transcript.length > keep) this.transcript = this.transcript.slice(-keep);
    this.emit(event);
  }

  private emit(event: MeetingEvent): void {
    for (const handler of this.handlers.get(event.kind) ?? []) {
      try {
        handler(event);
      } catch (err) {
        log.warn('meeting', 'handler-failed', { kind: event.kind, err: String(err) });
      }
    }
  }

  /** Send a message into the meeting chat. */
  async sendMessage(text: string): Promise<void> {
    if (this.ended) return;
    await sendMeetingText(this.client, this.meetingId, text);
  }

  /**
   * Start the `bots/events` poller. Used as the primary source until push is
   * proven, and as gap-fill afterwards. Idle rounds back off to 10s.
   */
  startPolling(): void {
    if (this.poller || this.stopped) return;
    const tick = async (): Promise<void> => {
      if (this.stopped || this.ended) return;
      try {
        const page = await fetchMeetingEvents(this.client, {
          meetingId: this.meetingId,
          ...(this.cursor ? { pageToken: this.cursor } : {}),
        });
        if (page.pageToken) this.cursor = page.pageToken;
        for (const item of page.items) this.ingest(item);
        this.idleRounds = page.items.length > 0 ? 0 : Math.min(this.idleRounds + 1, 3);
        // More pages queued → come back immediately instead of sleeping.
        if (page.hasMore) this.idleRounds = -1;
      } catch (err) {
        this.idleRounds = Math.min(this.idleRounds + 1, 3);
        log.warn('meeting', 'poll-failed', { meetingId: this.meetingId, err: String(err) });
      }
      if (this.stopped || this.ended) return;
      const base = this.config.pollIntervalMs;
      const delay = this.idleRounds < 0 ? 0 : Math.min(base * 2 ** this.idleRounds, 10_000);
      this.poller = setTimeout(() => void tick(), delay);
    };
    this.poller = setTimeout(() => void tick(), 0);
  }

  private stopPolling(): void {
    if (this.poller) clearTimeout(this.poller);
    this.poller = undefined;
  }

  /** Called when the meeting ends server-side: stop work, keep the transcript. */
  markEnded(): void {
    this.ended = true;
    this.stopTimers();
  }

  private stopTimers(): void {
    this.stopped = true;
    this.stopPolling();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  /** Leave the meeting. Idempotent — safe to call after the meeting ended. */
  async leave(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    this.stopTimers();
    if (this.ended) return; // already over; nothing to leave
    this.ended = true;
    await leaveMeeting(this.client, this.meetingId).catch((err) =>
      log.warn('meeting', 'leave-failed', { meetingId: this.meetingId, err: String(err) }),
    );
  }

  /** Tear down local timers without calling the API (process shutdown). */
  dispose(): void {
    this.stopTimers();
    this.handlers.clear();
  }
}
