import type { NormalizedMessage } from '@larksuite/channel';

import type { ChatMode } from '@/bot/chat-mode-cache';
import { lookupMessageThreadContext } from '@/bot/thread-id';
import { existingRootTopicScope } from '@/bot/topic-scope';
import { log } from '@/core/logger';
import { requireMentionForChat } from '@/policy/access';

import type { IntakeDeps } from './intake';
export type LogThreadModeOverride = (input: {
  chatId: string;
  resolvedMode: ChatMode;
  threadId: string;
}) => void;

export interface MessageRoute {
  message: NormalizedMessage;
  scope: string;
  mode: ChatMode;
}

export async function resolveMessageRoute(
  deps: IntakeDeps,
  msg: NormalizedMessage,
): Promise<MessageRoute> {
  const { channel, chatModeCache, sessions, sessionCatalog, logThreadModeOverride } = deps;
  const preview = msg.content.length > 80 ? `${msg.content.slice(0, 80)}…` : msg.content;

  // Resolve scope (and underlying chat mode) once at intake — every
  // downstream consumer keys off these.
  const resolvedMode = await chatModeCache.resolve(channel, msg.chatId);

  const emsg = await recoverMessageThread(deps, msg);
  const { threadId, rootId } = emsg;

  // Some groups are converted into topic groups after creation. In that state
  // getChatMode can lag behind the message event shape, so threadId is the
  // stronger signal for topic-scoped sessions and reply routing.
  const rootScope = existingRootTopicScope({ chatId: msg.chatId, rootId, sessions, sessionCatalog });
  const chatMode = threadId || rootScope ? 'topic' : resolvedMode;

  if (msg.chatType !== 'p2p' && threadId && resolvedMode !== 'topic') {
    chatModeCache.invalidate(msg.chatId);
    logThreadModeOverride({
      chatId: msg.chatId,
      resolvedMode,
      threadId,
    });
  }

  const scope = rootScope ?? (threadId ? `${msg.chatId}:${threadId}` : msg.chatId);

  log.info('intake', 'enter', {
    scope,
    chatType: msg.chatType,
    chatMode,
    resolvedMode,
    threadId,
    msgId: msg.messageId,
    sender: msg.senderId,
    preview,
    resources: msg.resources.length,
  });

  return { message: emsg, scope, mode: chatMode };
}

async function recoverMessageThread(
  deps: Pick<IntakeDeps, 'channel' | 'controls' | 'guard'>,
  msg: NormalizedMessage,
): Promise<NormalizedMessage> {
  const { channel, controls } = deps;

  // Message events can omit thread_id / root_id, including in topic groups
  // and DMs. Recover them from the raw message before choosing the session
  // scope, reply placement, and first-engagement topic context. Skip this
  // lookup for group messages we will ignore.
  let threadId = msg.threadId;
  let rootId = msg.rootId;
  const mayRespond =
    msg.chatType === 'p2p' ||
    msg.mentionedBot ||
    Boolean(deps.guard?.matches(msg).length) ||
    !requireMentionForChat(controls.profileConfig, controls.cfg, msg.chatId);

  if ((!threadId || !rootId) && mayRespond) {
    const context = await lookupMessageThreadContext(channel, msg.messageId);

    threadId ??= context.threadId;
    rootId ??= context.rootId;

    if (!msg.threadId && threadId) {
      log.info('intake', 'thread-id-backfilled', {
        chatId: msg.chatId,
        msgId: msg.messageId,
        threadId,
      });
    }

    if (!msg.rootId && rootId) {
      log.info('intake', 'thread-root-backfilled', {
        chatId: msg.chatId,
        msgId: msg.messageId,
        rootId,
      });
    }
  }

  // Carry the (possibly backfilled) threadId on the message so the batched
  // flush — which reads `firstMsg.threadId` for reply routing and topic scope —
  // sees it.
  return threadId === msg.threadId && rootId === msg.rootId ? msg : { ...msg, threadId, rootId };
}
