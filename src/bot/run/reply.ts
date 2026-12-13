import type { LarkChannel, NormalizedMessage } from '@larksuite/channel';

import { usesThreadSessions } from '@/agent/capability';
import { type MessageMode, resolveMessages } from '@/agent/messages';
import type { AgentEvent } from '@/agent/types';
import { finalAnswerOnlyState } from '@/bot/cot';
import type { ImRunRequest, ImRunResult } from '@/bot/im/types';
import { addWorkingReaction } from '@/bot/reaction';
import type { StartRunFlowResult } from '@/bot/run-flow';
import { renderCard } from '@/card/run-renderer';
import { initialState, type RunState } from '@/card/run-state';
import { renderText } from '@/card/text-renderer';
import type { Controls } from '@/commands';
import { getMessageReplyMode, getShowToolCalls } from '@/config/schema';
import { log } from '@/core/logger';

import { consumeRun } from './consumer';
import { createProgressProducer } from './progress-producer';
import {
  awaitRenderAwareStream,
  createLazyProgressStream,
  finalReplyState,
  recallIfEmptyStreamedReply,
  shouldOpenProgressStream,
} from './progress-stream';
import { scheduleWorkingReactionCleanup, sendCotDegradedNotice, sendFinalReply } from './reply-delivery';

interface ReplyInput {
  onProgress?: (messageId: string) => Promise<void>;
  channel: LarkChannel;
  controls: Controls;
  request: ImRunRequest;
  prepared: {
    chatId: string;
    requestedModel?: string;
    lastMsg: NormalizedMessage;
    sendOpts: { replyTo: string; replyInThread?: boolean };
  };
  flow: Extract<StartRunFlowResult, { ok: true }>;
  recordSession: (event: AgentEvent) => void;
  observedSession: () => { sessionId?: string; threadId?: string };
  idleTimeoutMs?: number;
  cardRenderOptions: { signCallback?: (action: string) => string };
}

export async function deliverRunReply(input: ReplyInput): Promise<ImRunResult | undefined> {
  const reply = createReplySession(input);
  const { channel, request, prepared } = input;
  const reactionPromise =
    request.runOptions?.pendingReaction === false ||
    request.cotRun.enabled ||
    reply.replyMode === 'card' ||
    reply.silent
      ? undefined
      : addWorkingReaction(channel, prepared.lastMsg.messageId);

  try {
    if (request.cotRun.enabled) {
      const cotReply = await deliverCotReply(reply);

      if (cotReply.handled) return cotReply.result;
    }

    if (reply.silent) return await deliverSilentReply(reply);

    // Mentions and send-time callbacks require a standalone final message,
    // including when COT is disabled or its creation failed.
    if (reply.requiresFinalReply) {
      const finalState = await reply.consume();
      await reply.sendFinal(finalAnswerOnlyState(finalState));
      return reply.resultFor(finalState);
    }

    if (reply.replyMode === 'card' || reply.replyMode === 'markdown') {
      await deliverProgressReply(reply, reply.replyMode);
    } else {
      const finalState = await reply.consume();

      await reply.sendFinal(finalAnswerOnlyState(finalState));
    }
  } catch (err) {
    log.fail('stream', err);

    const reason = err instanceof Error ? err.message : String(err);

    await request.cotRun.fail(reason);

    return { error: reason };
  } finally {
    scheduleWorkingReactionCleanup(channel, prepared.lastMsg.messageId, reactionPromise);
  }
}

function createReplySession(input: ReplyInput) {
  const { channel, controls, request, prepared, flow, cardRenderOptions } = input;
  const { scope, runOptions, cotRun } = request;
  const { chatId, sendOpts } = prepared;

  const replyMode = getMessageReplyMode(controls.cfg);
  const completionMentions = [...new Set(runOptions?.completionMentions?.filter(Boolean) ?? [])];

  log.info('flush', 'reply-mode', { mode: replyMode });

  // Fanout 从回合起点重放事件。只有关闭 CoT 的实时卡片需要内联正文。
  const consume = (
    flush: (state: RunState) => Promise<void> = async () => {},
    mode: MessageMode = 'separate',
  ) =>
    consumeRun({
      handle: flow.execution.handle,
      events: resolveMessages(flow.execution.subscribe(), mode),
      requestedModel: prepared.requestedModel,
      scope,
      idleTimeoutMs: input.idleTimeoutMs,
      recordSession: input.recordSession,
      flush,
    });
  const project = (state: RunState): RunState =>
    getShowToolCalls(controls.cfg)
      ? state
      : { ...state, blocks: state.blocks.filter((b) => b.kind !== 'tool') };
  let replyMessageId: string | undefined;
  const sendFinal = async (state: RunState) => {
    if (runOptions?.shouldSendReply && !runOptions.shouldSendReply(resultFor(state))) return;

    const mentions = [
      ...new Set((runOptions?.resolveCompletionMentions?.() ?? completionMentions).filter(Boolean)),
    ];
    replyMessageId = await sendFinalReply({
      channel,
      chatId,
      scope,
      state,
      replyMode,
      sendOpts,
      cardRenderOptions,
      completionMentions: mentions,
    });
  };
  const resultFor = (state: RunState): ImRunResult => ({
    finalText: state.finalText,
    ...input.observedSession(),
    cwdRealpath: flow.cwdRealpath,
    ...(replyMessageId ? { replyMessageId } : {}),
    ...(state.terminal !== 'done' ? { error: state.errorMsg ?? state.terminal } : {}),
  });

  return {
    channel,
    chatId,
    scope,
    sendOpts,
    cardRenderOptions,
    replyMode,
    cotRun,
    onProgress: async (id: string) => {
      await Promise.all([input.onProgress?.(id), runOptions?.onProgress?.(id)]);
    },
    execution: flow.execution,
    silent: runOptions?.reply === 'silent',
    requiresFinalReply:
      completionMentions.length > 0 ||
      Boolean(runOptions?.resolveCompletionMentions || runOptions?.shouldSendReply),
    isThreadAgent: () => usesThreadSessions(controls.profileConfig.agentKind),
    consume,
    project,
    sendFinal,
    resultFor,
  };
}

export type ReplySession = ReturnType<typeof createReplySession>;

async function deliverCotReply(reply: ReplySession) {
  const { cotRun, execution, scope } = reply;

  if (!(await cotRun.start({ runId: execution.runId, scope }))) {
    log.warn('cot', 'fallback-existing-reply', { reason: 'create-disabled' });

    return { handled: false as const };
  }

  if (reply.onProgress && cotRun.messageId) {
    try {
      await reply.onProgress(cotRun.messageId);
    } catch (err) {
      log.fail('run', err, { stage: 'record-progress' });
    }
  }

  const cotDone = cotRun.consume(execution.subscribe());

  const finalState = await reply.consume();

  await cotDone;

  if (reply.silent) {
    return { handled: true as const, result: reply.resultFor(finalState) };
  }

  if (cotRun.degradedReason) {
    await sendCotDegradedNotice({
      channel: reply.channel,
      chatId: reply.chatId,
      scope,
      sendOpts: reply.sendOpts,
      reason: cotRun.degradedReason,
    });
  }

  await reply.sendFinal(finalAnswerOnlyState(finalState));

  return { handled: true as const, result: reply.resultFor(finalState) };
}

async function deliverSilentReply(reply: ReplySession): Promise<ImRunResult> {
  const finalState = await reply.consume();

  return {
    ...reply.resultFor(finalState),
    ...(reply.cotRun.creationFailed ? { error: '无法创建 COT' } : {}),
  };
}

async function deliverProgressReply(reply: ReplySession, mode: 'card' | 'markdown') {
  let latestState: RunState = initialState;

  const producer = createProgressProducer(reply, mode);

  const progress = createLazyProgressStream(reply.scope, mode, () =>
    producer.open({
      abandoned: () => progress.abandoned(),
      state: () => reply.project(latestState),
      done: () => renderDone,
    }),
  );

  const renderDone = reply.consume(
    async (state) => {
      latestState = state;

      const projected = reply.project(state);

      if (shouldOpenProgressStream(projected)) progress.ensureOpen();

      await producer.update(projected);
    },
    reply.isThreadAgent() ? 'thread' : 'inline',
  );
  const fallback = async (state: RunState) => {
    if (reply.isThreadAgent()) return;

    const projected = reply.project(state);

    const body = renderText(projected);

    if (!body.trim()) return;

    const content =
      mode === 'card' ? { card: renderCard(projected, reply.cardRenderOptions) } : { markdown: body };

    await reply.channel.send(reply.chatId, content, reply.sendOpts);
  };

  try {
    await awaitRenderAwareStream({
      mode,
      progress,
      renderDone,
      producerStarted: producer.started,
      fallback,
    });
  } catch (err) {
    if (!reply.isThreadAgent()) throw err;

    log.fail('stream', err, { mode, step: 'progress-stream' });
  }

  const finalState = reply.project(latestState);

  await recallIfEmptyStreamedReply(reply.channel, progress, finalState, reply.scope);

  if (reply.isThreadAgent()) await reply.sendFinal(finalReplyState(progress, finalState));
}
