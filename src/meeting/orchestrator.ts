import type { LarkChannel } from '@larksuite/channel';

import { capabilityForProfile } from '@/agent/capability';
import { resolveMessages } from '@/agent/messages';
import type { ActiveRuns } from '@/bot/active-runs';
import { startRunFlow } from '@/bot/run-flow';
import type { Controls } from '@/commands';
import type { MeetingSummaryTarget } from '@/config/profile/schema';
import { log } from '@/core/logger';
import meeting from '@/prompts/meeting.json';
import type { RunExecutor } from '@/runtime/run-executor';
import type { SessionCatalog } from '@/session/catalog';
import type { SessionStore } from '@/session/store';
import type { WorkspaceStore } from '@/workspace/store';

import { describeMeetingError } from './manager';
import { buildMeetingPrompt, matchTrigger, STOP_WORDS, triggerPrefixes } from './meeting-prompt';
import type { MeetingSession } from './session';
import type { ChatEvent, MeetingEvent } from './types';

export {
  matchTrigger,
  triggerPrefixes,
  type MeetingPromptInput,
  buildMeetingPrompt,
} from './meeting-prompt';

/**
 * Turns in-meeting content into agent runs.
 *
 * Deliberate policy: the transcript is only ever **context**, never a trigger.
 * Running the coding agent because somebody said something out loud would be
 * both expensive and unsafe (an offhand remark could start editing code), so a
 * run needs an explicit ask — an in-meeting chat message prefixed with the
 * configured trigger, or a `/meeting ask` from IM.
 */

export interface MeetingAgentDeps {
  session: MeetingSession;
  channel: LarkChannel;
  controls: Controls;
  executor: RunExecutor;
  /** Needed to interrupt this meeting's run from inside the meeting. */
  activeRuns: ActiveRuns;
  sessions: SessionStore;
  sessionCatalog?: SessionCatalog;
  workspaces: WorkspaceStore;
}

/** Scope id for a meeting's agent session — one conversation per meeting. */
export function meetingScopeId(meetingId: string): string {
  return `meeting:${meetingId}`;
}

/** Subscribe the agent to a freshly-created session. */
export function attachMeetingAgent(deps: MeetingAgentDeps): void {
  const { session, controls } = deps;
  session.on('chat', (event) => {
    const chat = event as ChatEvent;
    // message_type 3 is an in-meeting reaction, not text — never a question.
    if (chat.messageType === 3) return;
    // Read the bot name live: it is only known after connect and can change.
    const prefixes = triggerPrefixes(
      controls.profileConfig.meeting.trigger,
      deps.channel.botIdentity?.name,
    );
    const question = matchTrigger(chat.content, prefixes);
    if (question === undefined) return; // not addressed to us
    if (!question) return; // addressed but empty
    const usedPrefix = prefixes.find((p) =>
      chat.content.trim().toLowerCase().startsWith(p.toLowerCase()),
    );

    if (STOP_WORDS.has(question.toLowerCase())) {
      const stopped = deps.activeRuns.interrupt(meetingScopeId(session.meetingId));
      void session
        .sendMessage(stopped ? '已中断当前任务。' : '当前没有正在执行的任务。')
        .catch((err) => log.warn('meeting', 'stop-reply-failed', { err: String(err) }));
      return;
    }

    // Asked from inside the meeting → answer where the conversation is.
    void answerInMeeting(deps, question, {
      deliver: 'broadcast',
      ...(usedPrefix ? { usedPrefix } : {}),
      ...(chat.from.name ? { askedBy: chat.from.name } : {}),
    }).catch((err) =>
      log.warn('meeting', 'answer-failed', { meetingId: session.meetingId, err: String(err) }),
    );
  });
}

export interface AnswerOptions {
  /** Name of the participant who asked (in-meeting triggers only). */
  askedBy?: string;
  /**
   * Who sees the answer.
   *  - `broadcast`: deliver per `respondIn` — used when the ask came from
   *    inside the meeting, where everyone is already in the conversation.
   *  - `caller`: return the text and deliver nothing — used by `/meeting
   *    notes|ask`, so a privately-typed command does NOT push its answer into
   *    the meeting where everybody would see it.
   */
  deliver: 'broadcast' | 'caller';
  /** Prefix the asker actually typed, so hints quote their wording back. */
  usedPrefix?: string;
}

/**
 * Run the agent with the meeting transcript as context. Returns the answer;
 * delivery depends on {@link AnswerOptions.deliver}.
 */
export async function answerInMeeting(
  deps: MeetingAgentDeps,
  question: string,
  opts: AnswerOptions,
): Promise<string> {
  const { session, controls } = deps;
  const config = controls.profileConfig.meeting;
  const transcript = session.recentTranscript(config.transcript.keep);
  const prompt = buildMeetingPrompt({
    question,
    transcript,
    topic: session.topic,
    ...(opts.askedBy ? { askedBy: opts.askedBy } : {}),
  });

  const answer = await runMeetingAgent(deps, prompt, opts.usedPrefix);
  if (!answer) return '';
  // The caller relays it themselves; never echo into the meeting.
  if (opts.deliver === 'caller') return answer;

  const target = config.respondIn;
  if (target === 'meeting' || target === 'both') {
    await session.sendMessage(answer).catch((err) =>
      log.warn('meeting', 'send-meeting-message-failed', {
        meetingId: session.meetingId,
        err: describeMeetingError(err),
      }),
    );
  }
  if ((target === 'im' || target === 'both') && session.originChatId) {
    await deps.channel
      .send(session.originChatId, { markdown: answer })
      .catch((err) => log.warn('meeting', 'send-im-failed', { err: String(err) }));
  }
  return answer;
}

/**
 * Summarize a finished meeting and deliver it over IM.
 *
 * Runs after the meeting ended, so the in-meeting lane is gone — the summary
 * can only go to a chat. Target order: the chat the bot was told to join from,
 * else the bot owner's DM (`send` accepts an `ou_*` id as a direct message).
 * With neither, there is nowhere to put it, so we skip loudly instead of
 * silently dropping the work.
 */
export async function summarizeEndedMeeting(deps: MeetingAgentDeps): Promise<void> {
  const { session, controls } = deps;
  if (!controls.profileConfig.meeting.summaryOnEnd) return;

  const transcript = session.recentTranscript();
  if (transcript.length === 0) {
    log.info('meeting', 'summary-skipped', { meetingId: session.meetingId, reason: 'empty-transcript' });
    return;
  }
  const target = resolveSummaryTarget(
    controls.profileConfig.meeting.summaryTarget,
    session.originChatId,
    controls.botOwnerId,
  );
  if (!target) {
    log.warn('meeting', 'summary-no-target', { meetingId: session.meetingId });
    return;
  }

  // deliver:'caller' — the meeting is over, so never try the in-meeting lane.
  const answer = await answerInMeeting(
    deps,
    meeting.summary,
    { deliver: 'caller' },
  ).catch((err) => {
    log.warn('meeting', 'summary-run-failed', { meetingId: session.meetingId, err: String(err) });
    return '';
  });
  if (!answer) return;

  const title = session.topic ?? session.meetingNo;
  await deps.channel
    .send(target.to, { markdown: `**会议纪要 · ${title}**\n\n${answer}` })
    .catch((err) => log.warn('meeting', 'summary-send-failed', { err: String(err) }));
  log.info('meeting', 'summary-sent', {
    meetingId: session.meetingId,
    lines: transcript.length,
    target: target.kind,
    fellBack: target.fellBack,
  });
}

export interface ResolvedSummaryTarget {
  to: string;
  kind: MeetingSummaryTarget;
  /** True when the preferred target was unavailable and the other one was used. */
  fellBack: boolean;
}

/**
 * Pick where the summary goes: the configured preference first, the other one as
 * a fallback. Keeping the fallback means a summary is never thrown away just
 * because the preferred lane is missing — a console-initiated join has no origin
 * chat, and an owner that never resolved has no DM.
 */
export function resolveSummaryTarget(
  preference: MeetingSummaryTarget,
  originChatId: string | undefined,
  botOwnerId: string | undefined,
): ResolvedSummaryTarget | undefined {
  const order: MeetingSummaryTarget[] =
    preference === 'owner' ? ['owner', 'origin'] : ['origin', 'owner'];
  for (const [index, kind] of order.entries()) {
    const to = kind === 'origin' ? originChatId : botOwnerId;
    if (to) return { to, kind, fellBack: index > 0 };
  }
  return undefined;
}

/** Submit one run and drain it into a single answer string. */
async function runMeetingAgent(
  deps: MeetingAgentDeps,
  prompt: string,
  usedPrefix?: string,
): Promise<string> {
  const { session, controls } = deps;
  const scopeId = meetingScopeId(session.meetingId);
  const capability = capabilityForProfile(controls.profileConfig);
  const result = await startRunFlow({
    scopeId,
    scope: {
      source: 'meeting',
      actorId: controls.botOwnerId ?? 'meeting',
      ...(session.originChatId ? { chatId: session.originChatId } : {}),
    },
    prompt,
    attachments: [],
    // Meeting content is already gated by "the bot was invited into the
    // meeting"; the per-chat allowlist doesn't apply here.
    access: { ok: true, reason: 'allowed-chat' },
    capability,
    profileConfig: controls.profileConfig,
    sessions: deps.sessions,
    ...(deps.sessionCatalog ? { sessionCatalog: deps.sessionCatalog } : {}),
    workspaces: deps.workspaces,
    executor: deps.executor,
    now: Date.now(),
    observability: {
      profile: controls.profile,
      agent: capability.agentId,
      source: 'meeting',
      stage: 'submit',
    },
  });

  if (!result.ok) {
    log.info('meeting', 'run-rejected', {
      meetingId: session.meetingId,
      reason: result.rejectReason.code,
    });
    // The generic "already running" text is a dead end inside a meeting, where
    // /stop isn't reachable — point at the in-meeting escape hatch instead.
    if (result.rejectReason.code === 'run-already-active') {
      // Quote back whatever the asker typed: answering someone who used the
      // bot-name prefix with the configured one reads like a different bot.
      const prefix =
        usedPrefix ??
        triggerPrefixes(controls.profileConfig.meeting.trigger, deps.channel.botIdentity?.name)[0] ??
        controls.profileConfig.meeting.trigger;
      return `上一个任务还在执行。发「${prefix} stop」可以中断它，然后再问我。`;
    }
    return result.rejectReason.userVisible;
  }

  let answer = '';
  for await (const event of resolveMessages(result.execution.subscribe())) {
    if (event.type === 'final_text') answer = event.content;
    if (event.type === 'error') {
      log.warn('meeting', 'run-error', { meetingId: session.meetingId });
    }
  }
  return answer.trim();
}

export type { MeetingEvent };
