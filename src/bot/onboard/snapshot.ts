import type { LarkChannel } from '@larksuite/channel';

import type { CommandContext } from '@/commands';

import {
  type FeishuMessageItem,
  fetchFeishuMessageItems,
  normalizeItemToQuoted,
  type QuotedContext,
} from '../quote';

const HISTORY_LIMIT = 100;
const TOPIC_LIMIT = 20;
const TOPIC_CONTEXT_MESSAGES = 20;
const PAGE_SIZE = 50;
const MESSAGE_CHARS = 2500;

interface OnboardMessage extends QuotedContext {
  pinned: boolean;
  mentionsRequester: boolean;
}

export interface OnboardSnapshot {
  name: string;
  description: string;
  messages: OnboardMessage[];
  pins: OnboardMessage[];
  failedThreads: number;
}

export async function fetchOnboardSnapshot(ctx: CommandContext): Promise<OnboardSnapshot> {
  const channel = ctx.channel;
  const chatId = ctx.msg.chatId;
  const [info, pinItems, roots] = await Promise.all([
    channel.getChatInfo(chatId),
    listPins(channel, chatId),
    listHistory(channel, 'chat', chatId),
  ]);
  const rawPins = await Promise.all(
    pinItems.map(async (messageId) => {
      const [item] = await fetchFeishuMessageItems(channel, messageId);
      if (!item?.message_id) throw new Error(`无法读取置顶消息 ${messageId}`);
      return item;
    }),
  );
  const threadIds = new Set<string>();
  if (ctx.msg.threadId) threadIds.add(ctx.msg.threadId);
  // Ordinary groups can have reply topics too. Their chat-history items may
  // omit thread_id, so recover it from known anchors as well as recent roots.
  const rootPrefix = `${chatId}:root:`;
  const knownRoots = [
    ...ctx.sessions.topicRootMessageIds(chatId),
    ...(ctx.sessionCatalog?.entries() ?? [])
      .filter((entry) => entry.scopeId.startsWith(rootPrefix))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((entry) => entry.scopeId.slice(rootPrefix.length)),
  ];
  const lookupIds = [
    ...new Set([
      ...knownRoots,
      ...rawPins.filter((item) => !item.thread_id).map((item) => item.message_id!),
      ...roots.filter((item) => !item.thread_id).map((item) => item.message_id!),
    ]),
  ]
    .filter(Boolean)
    .filter((id) => id !== ctx.msg.messageId)
    .slice(0, 40);
  const lookups = await mapSettledLimited(lookupIds, 4, async (id) => {
    const [item] = await fetchFeishuMessageItems(channel, id);
    return item?.thread_id;
  });
  for (const result of lookups) {
    if (threadIds.size >= TOPIC_LIMIT) break;
    if (result.status === 'fulfilled' && result.value) threadIds.add(result.value);
  }
  for (const item of roots) {
    if (threadIds.size >= TOPIC_LIMIT) break;
    if (item.thread_id) threadIds.add(item.thread_id);
  }
  for (const pin of rawPins) {
    if (!pin?.message_id) continue;
    let threadId = pin.thread_id;
    if (!threadId) {
      const lookup = lookups[lookupIds.indexOf(pin.message_id)];
      if (lookup?.status === 'fulfilled') threadId = lookup.value;
    }
    if (threadId) threadIds.add(threadId);
  }
  const threadResults = await mapSettledLimited([...threadIds], 4, (id) =>
    listHistory(channel, 'thread', id),
  );
  const failedThreads =
    threadResults.filter((result) => result.status === 'rejected').length +
    lookups.filter((result) => result.status === 'rejected').length;
  const candidates = [
    ...roots,
    ...threadResults.flatMap((result) => (result.status === 'fulfilled' ? result.value : [])),
  ].filter((item) => item.message_id && !item.deleted && item.message_id !== ctx.msg.messageId);
  const unique = new Map<string, FeishuMessageItem>();
  for (const item of candidates) unique.set(item.message_id!, item);
  // Keep recent context from each fetched topic even when newer main-chat
  // traffic would push its completion/confirmation out of the global window.
  const topicContextIds = new Set(
    threadResults.flatMap((result) =>
      result.status === 'fulfilled'
        ? result.value.slice(0, TOPIC_CONTEXT_MESSAGES).map((item) => item.message_id)
        : [],
    ),
  );
  const recent = [...unique.values()]
    .sort((a, b) => Number(b.create_time ?? 0) - Number(a.create_time ?? 0))
    .filter((item, index) => index < HISTORY_LIMIT || topicContextIds.has(item.message_id));
  const pinIds = new Set(pinItems);
  const normalized = await Promise.all(
    recent.map((item) =>
      normalizeOnboardItem(channel, item, ctx.msg.senderId, pinIds.has(item.message_id!)),
    ),
  );
  const pins = await Promise.all(
    rawPins
      .filter((item): item is FeishuMessageItem => Boolean(item?.message_id))
      .map((item) => normalizeOnboardItem(channel, item, ctx.msg.senderId, true)),
  );
  return {
    name: info.name ?? '',
    description: info.description ?? '',
    messages: normalized.filter((item): item is OnboardMessage => Boolean(item)).reverse(),
    pins: pins.filter((item): item is OnboardMessage => Boolean(item)),
    failedThreads,
  };
}

async function listPins(channel: LarkChannel, chatId: string): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await channel.rawClient.im.v1.pin.list({
      params: { chat_id: chatId, page_size: PAGE_SIZE, ...(pageToken ? { page_token: pageToken } : {}) },
    });
    if (res.code !== undefined && res.code !== 0)
      throw new Error(`读取置顶消息失败：${res.msg ?? res.code}`);
    ids.push(...(res.data?.items ?? []).map((item) => item.message_id));
    pageToken = res.data?.has_more ? res.data.page_token : undefined;
  } while (pageToken);
  return [...new Set(ids)];
}

async function mapSettledLimited<T, R>(
  items: T[],
  concurrency: number,
  map: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        try {
          results[index] = { status: 'fulfilled', value: await map(items[index]!) };
        } catch (reason) {
          results[index] = { status: 'rejected', reason };
        }
      }
    }),
  );
  return results;
}

async function listHistory(
  channel: LarkChannel,
  type: 'chat' | 'thread',
  id: string,
): Promise<FeishuMessageItem[]> {
  const items: FeishuMessageItem[] = [];
  let pageToken: string | undefined;
  do {
    const res = await channel.rawClient.im.v1.message.list({
      params: {
        container_id_type: type,
        container_id: id,
        sort_type: 'ByCreateTimeDesc',
        page_size: PAGE_SIZE,
        ...(pageToken ? { page_token: pageToken } : {}),
      },
    });
    if (res.code !== undefined && res.code !== 0)
      throw new Error(`读取${type === 'chat' ? '群' : '话题'}消息失败：${res.msg ?? res.code}`);
    const data = res.data;
    items.push(...(data?.items ?? []));
    pageToken = data?.has_more ? data.page_token : undefined;
  } while (pageToken && items.length < HISTORY_LIMIT);
  return items.slice(0, HISTORY_LIMIT);
}

async function normalizeOnboardItem(
  channel: LarkChannel,
  item: FeishuMessageItem,
  requester: string,
  pinned: boolean,
): Promise<OnboardMessage | undefined> {
  const quoted = await normalizeItemToQuoted(channel, item, async (messageId) =>
    messageId === item.message_id && item.msg_type !== 'merge_forward'
      ? [item]
      : fetchFeishuMessageItems(channel, messageId),
  );
  if (!quoted) return undefined;
  return {
    ...quoted,
    content: quoted.content.slice(0, MESSAGE_CHARS),
    pinned,
    mentionsRequester: quoted.mentionedOpenIds?.includes(requester) === true,
  };
}
