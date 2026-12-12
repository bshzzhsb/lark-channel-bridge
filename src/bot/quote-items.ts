import type {
  ApiMessageItem,
  LarkChannel,
  NormalizedMessage,
  RawMessageEvent,
} from '@larksuite/channel';
import { normalize } from '@larksuite/channel';

import { log } from '@/core/logger';

import { expandInteractiveCard } from './interactive-card';
import type { QuotedContext } from './quote';

type MessageGetResponse = Awaited<ReturnType<LarkChannel['rawClient']['im']['v1']['message']['get']>>;
export type FeishuMessageItem = NonNullable<NonNullable<MessageGetResponse['data']>['items']>[number];

/** The channel wrapper forwards message.get items but publishes a narrower item type. */
export async function fetchFeishuMessageItems(
  channel: LarkChannel,
  messageId: string,
  cardContentType: string | null = 'user_card_content',
): Promise<FeishuMessageItem[]> {
  return (await channel.fetchRawMessage(messageId, {
    cardContentType,
  })) as unknown as FeishuMessageItem[];
}

/**
 * Fetch and normalize the content of a message that the user is reply-quoting.
 *
 * Why this is non-trivial: `im.v1.message.get` returns a flat message item
 * list (parent + descendants for merge_forward), but the bot intake pipeline
 * deals in `NormalizedMessage`. We synthesize a `RawMessageEvent` from the
 * parent item and feed it through the SDK's `normalize` so merge_forward gets
 * the same `<forwarded_messages>` expansion path that live events do.
 *
 * `chatId` / `chatType` on the synthesized raw event don't have to be real —
 * normalize doesn't validate them, and downstream only uses the resulting
 * `content`. Same for mentions (we don't pass any).
 */
/**
 * Rewrite an interactive sub-message's body.content so the SDK's
 * `convertInteractive` → `walkCard` finds a text node and emits real card
 * content instead of the literal `[interactive card]` placeholder. We wrap
 * our expanded `<interactive_card>` block as a `plain_text` node — that's
 * one of the three tags walkCard treats as text-bearing
 * (plain_text / lark_md / markdown).
 *
 * This is the merge_forward fix: sub-messages bypass the parent-level
 * expansion because the SDK assembles `<forwarded_messages>` internally from
 * each sub's flattened form, so we have to inject expansion at the sub-fetch
 * layer.
 */
export function preExpandInteractive(item: FeishuMessageItem): FeishuMessageItem {
  if (item.msg_type !== 'interactive') return item;
  const raw = item.body?.content;
  if (typeof raw !== 'string' || raw.length === 0) return item;
  const expanded = expandInteractiveCard('[interactive card]', raw);
  // expandInteractiveCard returns the placeholder unchanged when there's
  // nothing to expand — skip rewriting in that case to avoid double wrapping.
  if (expanded === '[interactive card]') return item;
  const wrapper = JSON.stringify({ tag: 'plain_text', content: expanded });
  return { ...item, body: { ...item.body, content: wrapper } };
}

function mapSenderType(raw: unknown): 'user' | 'bot' | undefined {
  if (raw === 'user') return 'user';
  if (raw === 'app' || raw === 'bot') return 'bot';
  return undefined;
}

function normalizedMentions(
  value: FeishuMessageItem['mentions'],
): RawMessageEvent['message']['mentions'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const mention = item as { key?: unknown; id?: unknown; name?: unknown };
    const id =
      typeof mention.id === 'string'
        ? { open_id: mention.id }
        : mention.id && typeof mention.id === 'object'
          ? (mention.id as { open_id?: string; user_id?: string; union_id?: string })
          : undefined;
    if (typeof mention.key !== 'string' || !id) return [];
    return [
      { key: mention.key, id, ...(typeof mention.name === 'string' ? { name: mention.name } : {}) },
    ];
  });
}

/** Preserve resources and event identity when replaying a historical group message. */
export async function normalizeHistoryMessage(
  channel: LarkChannel,
  item: FeishuMessageItem,
  chatId: string,
): Promise<NormalizedMessage> {
  const raw: RawMessageEvent = {
    sender: { sender_id: { open_id: item.sender?.id }, sender_type: item.sender?.sender_type },
    message: {
      message_id: item.message_id!,
      chat_id: chatId,
      chat_type: 'group',
      message_type: item.msg_type ?? 'text',
      content: item.body?.content ?? '',
      create_time: String(item.create_time ?? 0),
      mentions: normalizedMentions(item.mentions),
      thread_id: item.thread_id,
      root_id: item.root_id,
      parent_id: item.parent_id,
    },
  };
  const message = await normalize(raw, {
    botIdentity: channel.botIdentity ?? { openId: '', name: '' },
    fetchSubMessages: async (id) => (await fetchFeishuMessageItems(channel, id)).map(toApiMessageItem),
  });
  return { ...message, raw };
}

function toApiMessageItem(item: FeishuMessageItem): ApiMessageItem {
  return { ...item, mentions: normalizedMentions(item.mentions) };
}

/**
 * Normalize a single fetched message item (from `im.v1.message.get` or
 * `im.v1.message.list`) into a {@link QuotedContext}. Shared by the reply-quote
 * path and the topic-context path. `fetchSubMessages` resolves merge_forward
 * children — callers decide whether to reuse an already-fetched batch or fetch
 * fresh.
 */
export async function normalizeItemToQuoted(
  channel: LarkChannel,
  parent: FeishuMessageItem,
  fetchSubMessages: (mid: string) => Promise<FeishuMessageItem[]>,
): Promise<QuotedContext | undefined> {
  if (!parent.message_id) return undefined;
  const senderOpenId = parent.sender?.id;
  const fakeRaw: RawMessageEvent = {
    sender: { sender_id: { open_id: senderOpenId } },
    message: {
      message_id: parent.message_id,
      // chat_id / chat_type aren't actually used by normalize's converters,
      // but the field is required by the type. Empty strings are safe.
      chat_id: '',
      chat_type: 'group',
      message_type: parent.msg_type ?? 'text',
      content: parent.body?.content ?? '',
      create_time: parent.create_time !== undefined ? String(parent.create_time) : undefined,
      mentions: normalizedMentions(parent.mentions),
    },
  };

  const botIdentity = channel.botIdentity ?? { openId: '', name: '' };
  try {
    const normalized = await normalize(fakeRaw, {
      botIdentity,
      fetchSubMessages: async (mid) => (await fetchSubMessages(mid)).map(toApiMessageItem),
      // We want the raw content here, not the trimmed @bot mention form.
      stripBotMentions: false,
    });
    const createMs = parent.create_time ? Number.parseInt(String(parent.create_time), 10) : 0;
    return {
      messageId: parent.message_id,
      senderId: senderOpenId ?? '',
      senderName: normalized.senderName,
      senderType: mapSenderType(parent.sender?.sender_type),
      createdAt: Number.isFinite(createMs) && createMs > 0 ? new Date(createMs).toISOString() : '',
      // For zero-text interactive cards the SDK gave us "[interactive card]"
      // — substitute the raw JSON so Claude can still see what was quoted.
      content: expandInteractiveCard(normalized.content, parent.body?.content),
      rawContentType: parent.msg_type ?? 'text',
      mentionedOpenIds: normalizedMentions(parent.mentions)
        ?.map((mention) => mention.id.open_id)
        .filter((id): id is string => Boolean(id)),
      ...(parent.thread_id ? { threadId: parent.thread_id } : {}),
      ...(parent.root_id ? { rootId: parent.root_id } : {}),
      ...(parent.parent_id ? { parentId: parent.parent_id } : {}),
    };
  } catch (err) {
    log.warn('quote', 'normalize-failed', {
      messageId: parent.message_id,
      err: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
