import type { LarkChannel, NormalizedMessage } from '@larksuite/channel';

import { modelLabel, normalizeModelSelection, resolveModelArg } from '@/agent/models';
import { type AgentRunContextMessage, buildAgentPrompt } from '@/agent/prompt';
import { fetchQuotedContext, fetchTopicContext, type QuotedContext } from '@/bot/quote';
import type { Controls } from '@/commands';
import { effectiveLarkCliIdentity } from '@/config/profile/schema';
import { log } from '@/core/logger';
import { toPromptAttachment } from '@/media/attachment';
import type { LocalAttachment, MediaCache } from '@/media/cache';
import im from '@/prompts/im.json';
import { renderPrompt } from '@/prompts/render';
import type { SessionCatalog } from '@/session/catalog';
import type { SessionStore } from '@/session/store';

import {
  buildPromptContext,
  isDefined,
  replyQuoteTargetForMessage,
  senderAnnotation,
  stripAttachmentRefs,
  toPromptInteractiveCard,
  toPromptQuote,
  toPromptTopicMessage,
} from './prompt-context';
import type { ImRunRequest } from './types';

export interface ImPromptDeps {
  channel: LarkChannel;
  media: MediaCache;
  controls: Controls;
  sessions: SessionStore;
  sessionCatalog?: SessionCatalog;
}

export function createImPromptPreparer(deps: ImPromptDeps) {
  const lastRunModelByScope = new Map<string, string>();

  return async (request: ImRunRequest) => {
    const { channel, controls } = deps;
    const { batch, scope, runOptions } = request;

    const attachments = await resolveAttachments(deps, request);
    const batchIds = new Set(batch.map((m) => m.messageId));

    const quotes = await resolveQuotes(channel, request, batchIds);

    const topicContext = await resolveTopicHistory(deps, request, batchIds, quotes);

    const excluded = new Set([
      ...batchIds,
      ...quotes.map((q) => q.messageId),
      ...topicContext.map((q) => q.messageId),
    ]);
    const contextMessages = (runOptions?.contextMessages ?? []).filter((message) => {
      if (excluded.has(message.messageId)) return false;

      excluded.add(message.messageId);
      return true;
    });

    const model = resolveModelInstructions(controls, lastRunModelByScope, scope);
    const { requestedModel, modelSwitched, modelSelection } = model;
    const extraInstructions = [...(model.extraInstructions ?? []), ...(runOptions?.instructions ?? [])];
    const prompt =
      runOptions?.prompt !== undefined
        ? [
            ...extraInstructions,
            contextMessages.length > 0
              ? buildAgentPrompt({
                  context: buildPromptContext(batch, batch[0]!, channel.botIdentity),
                  contextMessages,
                  userInput: runOptions.prompt,
                })
              : runOptions.prompt,
          ]
            .filter(Boolean)
            .join('\n\n')
        : buildPrompt({
            batch,
            attachments,
            quotes,
            topicContext,
            contextMessages,
            botIdentity: channel.botIdentity,
            allowUserAuth: effectiveLarkCliIdentity(controls.profileConfig) === 'user-default',
            extraInstructions,
          });

    log.info('prompt', 'built', {
      promptChars: prompt.length,
      quotes: quotes.length,
      topicContext: topicContext.length,
      contextMessages: contextMessages.length,
      ...(modelSwitched ? { modelSwitchedTo: modelSelection } : {}),
    });

    return { prompt, attachments, requestedModel };
  };
}

function buildPrompt(input: {
  batch: NormalizedMessage[];
  attachments: LocalAttachment[];
  quotes: QuotedContext[];
  topicContext: QuotedContext[];
  contextMessages: AgentRunContextMessage[];
  botIdentity?: { openId: string; name?: string };
  allowUserAuth: boolean;
  extraInstructions: string[];
}): string {
  const { batch, attachments, quotes, topicContext, contextMessages, botIdentity, extraInstructions } =
    input;
  const first = batch[0];

  if (!first) return '';

  const context = buildPromptContext(batch, first, botIdentity);
  const userInput = buildUserInput(batch, attachments);
  const interactiveCards = batch.map(toPromptInteractiveCard).filter(isDefined);

  // 仅按本轮真实消息和当前身份策略补充说明，不根据用户文本猜测场景。
  const instructions: string[] = [];
  if (context.chatType === 'group') instructions.push(im.group);
  if (context.chatType === 'p2p' && input.allowUserAuth) instructions.push(im.oauth);
  if (quotes.length) instructions.push(im.quoted);
  if (interactiveCards.length || quotes.some((q) => q.rawContentType === 'interactive')) {
    instructions.push(im.card);
  }

  return buildAgentPrompt({
    context,
    instructions: [...instructions, ...extraInstructions],
    userInput,
    contextMessages,
    ...(topicContext.length > 0 ? { topicContext: topicContext.map(toPromptTopicMessage) } : {}),
    quotedMessages: quotes.map(toPromptQuote),
    interactiveCards,
    attachments: attachments.map(toPromptAttachment),
  });
}

function buildUserInput(batch: NormalizedMessage[], attachments: LocalAttachment[]): string {
  const fileKeys = batch.flatMap((m) => m.resources.map((r) => r.fileKey));
  // When the debounce window merged messages (possibly from several senders —
  // common in bot-at-bot group chats), annotate each segment with its sender
  // so the agent can tell who said what. Single-message batches stay verbatim.
  const annotate = batch.length > 1;

  const texts = batch
    .map((m) => {
      const text = stripAttachmentRefs(m.content, fileKeys).trim();

      if (!text) return '';

      return annotate ? `${senderAnnotation(m)} ${text}` : text;
    })
    .filter(Boolean);

  return texts.length > 0
    ? texts.join('\n\n')
    : attachments.length > 0
      ? im.attachments
      : im.ping;
}

async function resolveAttachments(deps: ImPromptDeps, request: ImRunRequest) {
  const { media, controls } = deps;
  const { batch, runOptions } = request;

  const resourceItems = batch.flatMap((m) =>
    m.resources.map((r) => ({ messageId: m.messageId, resource: r })),
  );
  const attachments =
    runOptions?.prompt === undefined
      ? await media.resolve(resourceItems, controls.profileConfig.attachments)
      : [];

  if (attachments.length > 0) {
    log.info('media', 'resolved', { count: attachments.length });

    for (const attachment of attachments) {
      log.info('attachment', 'decision', {
        decision: attachment.decision,
        kind: attachment.kind,
        hash: attachment.hash,
        size: attachment.size,
        sourceMessageId: attachment.sourceMessageId,
        reason: attachment.rejectionReason,
      });
    }
  }

  return attachments;
}

async function resolveQuotes(channel: LarkChannel, request: ImRunRequest, batchIds: Set<string>) {
  const { batch, mode, runOptions } = request;
  const quoteTargets =
    runOptions?.prompt !== undefined
      ? []
      : [
          ...new Set(
            batch
              .map((m) => replyQuoteTargetForMessage(m, mode))
              .filter((id): id is string => Boolean(id) && !batchIds.has(id!)),
          ),
        ];
  const quotes: QuotedContext[] = [];

  for (const targetId of quoteTargets) {
    const q = await fetchQuotedContext(channel, targetId);

    if (q) {
      quotes.push(q);
      log.info('quote', 'fetched', {
        messageId: targetId,
        type: q.rawContentType,
        contentChars: q.content.length,
      });
    }
  }

  return quotes;
}

async function resolveTopicHistory(
  deps: ImPromptDeps,
  request: ImRunRequest,
  batchIds: Set<string>,
  quotes: QuotedContext[],
) {
  const { channel, sessions, sessionCatalog } = deps;
  const { batch, scope, mode, runOptions } = request;
  const threadId = batch[0]?.threadId;
  let topicContext: QuotedContext[] = [];

  const hasTopicSession = Boolean(
    sessions.getRaw(scope)?.sessionId ||
      sessionCatalog?.entries().some((entry) => entry.scopeId === scope && entry.status === 'active'),
  );

  if (runOptions?.prompt === undefined && mode === 'topic' && threadId && !hasTopicSession) {
    const exclude = new Set(batchIds);

    for (const quote of quotes) exclude.add(quote.messageId);

    const rootMessageId = batch.find((m) => Boolean(m.rootId))?.rootId;

    topicContext = await fetchTopicContext(channel, threadId, {
      maxMessages: 50,
      rootMessageId,
      excludeIds: exclude,
    });

    if (topicContext.length > 0) {
      log.info('topic', 'context-fetched', {
        scope,
        threadId,
        count: topicContext.length,
      });
    }
  }

  return topicContext;
}

function resolveModelInstructions(
  controls: Controls,
  lastRunModelByScope: Map<string, string>,
  scope: string,
) {
  const agentKind = controls.profileConfig.agentKind;
  const modelPref = controls.profileConfig.preferences.model;

  const modelSelection = normalizeModelSelection(agentKind, modelPref);

  const requestedModel = resolveModelArg(agentKind, modelPref);

  const prevModel = lastRunModelByScope.get(scope);
  const modelSwitched = prevModel !== undefined && prevModel !== modelSelection;

  lastRunModelByScope.set(scope, modelSelection);

  const extraInstructions = modelSwitched
    ? [renderPrompt(im.modelChange, { model: modelLabel(agentKind, modelPref) })]
    : undefined;

  return { requestedModel, extraInstructions, modelSwitched, modelSelection };
}
