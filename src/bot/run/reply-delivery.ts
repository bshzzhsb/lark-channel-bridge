import type { LarkChannel } from '@larksuite/channel';

import { setTimeout as delay } from 'node:timers/promises';

import { removeReaction } from '@/bot/reaction';
import { renderCard } from '@/card/run-renderer';
import type { RunState } from '@/card/run-state';
import { renderText } from '@/card/text-renderer';
import { getMessageReplyMode } from '@/config/schema';
import { log } from '@/core/logger';

const REACTION_CLEANUP_GRACE_MS = 1000;

export async function sendFinalReply(input: {
  channel: LarkChannel;
  chatId: string;
  scope: string;
  state: RunState;
  replyMode: ReturnType<typeof getMessageReplyMode>;
  sendOpts: { replyTo: string; replyInThread?: boolean };
  cardRenderOptions: { signCallback?: (action: string) => string };
  completionMentions: string[];
}): Promise<string | undefined> {
  const inlineMentionIds = new Set<string>();
  const allowedMentionIds = new Set(input.completionMentions);
  const state = {
    ...input.state,
    blocks: input.state.blocks.map((block) =>
      block.kind === 'text'
        ? {
            ...block,
            content: block.content.replace(/\[\[at:([^\]\s]+)\]\]/g, (_marker, id: string) => {
              if (!allowedMentionIds.has(id)) return '';
              inlineMentionIds.add(id);
              const attribute = input.replyMode === 'card' ? 'id' : 'user_id';
              return `<at ${attribute}=${JSON.stringify(id)}></at>`;
            }),
          }
        : block,
    ),
  };
  const body = renderText(state);

  // Nothing deliverable to send (agent produced no text on a clean finish;
  // error/interrupt/timeout keep `body` non-empty via their notices). Skip
  // rather than post an empty card that renders as "(no content)".
  if (!body.trim()) {
    log.info('outbound', 'skip-empty', { scope: input.scope, mode: input.replyMode });

    return;
  }

  const mentionIds = input.completionMentions.filter((id) => !inlineMentionIds.has(id));
  const cardState =
    mentionIds.length > 0
      ? {
          ...state,
          blocks: [
            {
              kind: 'text' as const,
              content: mentionIds.map((id) => `<at id=${JSON.stringify(id)}></at>`).join(' '),
              streaming: false,
            },
            ...state.blocks,
          ],
        }
      : state;
  const content =
    input.replyMode === 'card'
      ? { card: renderCard(cardState, input.cardRenderOptions) }
      : { markdown: body };
  const sendOpts =
    input.replyMode !== 'card' && mentionIds.length > 0
      ? {
          ...input.sendOpts,
          mentions: mentionIds.map((id, index) => ({ key: `@recipient_${index}`, openId: id })),
        }
      : input.sendOpts;

  const result = await input.channel.send(input.chatId, content, sendOpts);

  requireMessageReceipt(result, input.replyMode);
  log.info('outbound', 'sent', outboundLogFields(input, input.replyMode, body, result));
  return result.messageId;
}

function requireMessageReceipt(result: { messageId?: string }, type: string): void {
  if (!result.messageId?.trim()) {
    throw new Error(`final ${type} reply missing message receipt`);
  }
}

export async function sendCotDegradedNotice(input: {
  channel: LarkChannel;
  chatId: string;
  scope: string;
  sendOpts: { replyTo: string; replyInThread?: boolean };
  reason: string;
}): Promise<void> {
  log.warn('cot', 'degraded', {
    scope: input.scope,
    reason: input.reason,
    replyInThread: input.sendOpts.replyInThread === true,
  });

  try {
    await input.channel.send(
      input.chatId,
      { markdown: 'COT 过程消息更新失败，已停止展示过程；最终答案仍会继续发送。' },
      input.sendOpts,
    );
  } catch (err) {
    log.warn('cot', 'degraded-notice-failed', {
      scope: input.scope,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

function outboundLogFields(
  input: {
    scope?: string;
    replyMode: ReturnType<typeof getMessageReplyMode>;
    sendOpts?: { replyTo?: string; replyInThread?: boolean };
  },
  type: string,
  body: string,
  result?: { messageId?: string },
): Record<string, unknown> {
  return {
    type,
    scope: input.scope,
    mode: input.replyMode,
    chars: body.length,
    messageId: result?.messageId,
    replyTo: input.sendOpts?.replyTo,
    replyInThread: input.sendOpts?.replyInThread === true,
  };
}

export function scheduleWorkingReactionCleanup(
  channel: LarkChannel,
  messageId: string,
  reactionPromise: Promise<string | undefined> | undefined,
): void {
  if (!reactionPromise) return;

  void (async () => {
    const reactionResult = reactionPromise.then(
      (reactionId) => ({ ok: true as const, reactionId }),
      (err) => ({ ok: false as const, err }),
    );

    const settled = await Promise.race([
      reactionResult,
      delay(REACTION_CLEANUP_GRACE_MS),
    ]);

    if (!settled) {
      log.warn('reaction', 'cleanup-deferred', {
        messageId,
        graceMs: REACTION_CLEANUP_GRACE_MS,
      });
      void reactionResult.then((result) => {
        if (!result.ok || !result.reactionId) return;

        void removeReaction(channel, messageId, result.reactionId);
      });

      return;
    }

    if (!settled.ok || !settled.reactionId) return;

    await removeReaction(channel, messageId, settled.reactionId);
  })();
}
