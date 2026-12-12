import type { NormalizedMessage } from '@larksuite/channel';

import { type FeishuMessageItem, fetchFeishuMessageItems } from '../quote';
import { GuardMessageContext, isGroupContextItem } from './context';
import type { GuardDeps } from './types';

// 实时观察和历史分页共同用于判断消息是否已经得到正式回复。
export class GuardHistory {
  private readonly observedReplies = new Map<string, Set<string>>();
  constructor(
    private readonly deps: GuardDeps,
    private readonly stopped: () => boolean,
  ) {}

  observe(msg: NormalizedMessage): void {
    if (!msg.replyToMessageId) return;

    const key = guardKey(msg.chatId, msg.replyToMessageId);
    const senders = this.observedReplies.get(key) ?? new Set<string>();
    senders.add(msg.senderId);
    this.observedReplies.set(key, senders);

    if (this.observedReplies.size > 1000)
      this.observedReplies.delete(this.observedReplies.keys().next().value!);
  }

  async answered(msg: NormalizedMessage, recipients: string[]): Promise<boolean> {
    const observed = this.observedReplies.get(guardKey(msg.chatId, msg.messageId));
    if (recipients.some((id) => observed?.has(id))) return true;

    const [item] = await fetchFeishuMessageItems(this.deps.channel, msg.messageId);
    if (!item?.message_id) throw new Error('无法确认原消息状态');
    if (item.deleted) return true;

    const threadId = item.thread_id ?? msg.threadId;
    const replies = threadId
      ? await this.list('thread', threadId, undefined, Number(item.create_time))
      : await this.list('chat', msg.chatId, undefined, Number(item.create_time));

    const botIds = [
      this.deps.channel.botIdentity?.openId,
      this.deps.channel.botIdentity?.userId,
      this.deps.controls.cfg.accounts.app.id,
    ].filter(Boolean);
    return replies.some((reply) => {
      if (reply.deleted || reply.message_id === msg.messageId || !reply.message_id) return false;
      if (reply.parent_id !== msg.messageId && !(reply.root_id === msg.messageId && !reply.parent_id))
        return false;
      if (recipients.includes(reply.sender?.id ?? '')) return true;

      // COT has its own message type; also remember progress IDs issued by this bridge.
      return (
        botIds.includes(reply.sender?.id) &&
        !this.deps.store.isProgress(reply.message_id) &&
        ['text', 'post', 'interactive'].includes(reply.msg_type ?? '') &&
        !/"(?:streaming_mode|cot_id)"\s*:\s*(?:true|")/.test(reply.body?.content ?? '')
      );
    });
  }

  createMessageContext(chatId: string, snapshot: FeishuMessageItem[] = []): GuardMessageContext {
    return new GuardMessageContext(
      this.deps.channel,
      (limit, after, before) =>
        this.list(
          'chat',
          chatId,
          limit,
          after,
          before,
          (item) => isGroupContextItem(item) && !this.deps.store.isProgress(item.message_id!),
        ),
      snapshot.map((item) =>
        this.deps.store.isProgress(item.message_id!) ? { ...item, deleted: true } : item,
      ),
    );
  }

  async list(
    type: 'chat' | 'thread',
    id: string,
    limit = Infinity,
    after?: number,
    before?: number,
    accept?: (item: FeishuMessageItem) => boolean,
  ): Promise<FeishuMessageItem[]> {
    const items: FeishuMessageItem[] = [];
    const tokens = new Set<string>();
    let token: string | undefined;

    do {
      const res = await this.deps.channel.rawClient.im.v1.message.list({
        params: {
          container_id_type: type,
          container_id: id,
          sort_type: 'ByCreateTimeDesc',
          page_size: 50,
          ...(token ? { page_token: token } : {}),
          ...(after ? { start_time: String(Math.floor(after / 1000)) } : {}),
          ...(before ? { end_time: String(Math.ceil(before / 1000)) } : {}),
        },
      });

      if (res.code !== undefined && res.code !== 0) throw new Error(res.msg ?? `飞书错误 ${res.code}`);
      if (!res.data || (!Array.isArray(res.data.items) && res.data.has_more !== false)) {
        throw new Error('历史消息接口未返回有效数据');
      }

      items.push(
        ...(res.data.items ?? []).filter(
          (item) =>
            (!before || Number(item.create_time) < before) &&
            (after === undefined || Number(item.create_time) >= after) &&
            (!accept || accept(item)),
        ),
      );
      token = res.data.has_more ? res.data.page_token : undefined;
      if (res.data.has_more && !token) throw new Error('历史消息缺少分页标记');
      if (token && tokens.has(token)) throw new Error('历史消息分页标记重复');
      if (token) tokens.add(token);
    } while (token && items.length < limit && !this.stopped());

    return items.slice(0, limit);
  }
}

export function guardKey(chatId: string, id: string): string {
  return JSON.stringify([chatId, id]);
}
