import type { NormalizedMessage } from '@larksuite/channel';

import type { AgentRunContextMessage } from '@/agent/prompt';
import type { CommandContext } from '@/commands';
import { log } from '@/core/logger';
import { canUseGroup } from '@/policy/access';

import { fetchFeishuMessageItems, normalizeHistoryMessage } from '../quote';
import { startPendingReaction } from '../reaction';
import { existingRootTopicScope, rootTopicScope } from '../topic-scope';
import { GuardMessageContext } from './context';
import { GuardHistory, guardKey } from './history';
import { GuardSubscriptions } from './subscriptions';
import type { GuardDeps } from './types';

export type { GuardDeps } from './types';

interface GuardTask {
  message: NormalizedMessage;
  recipients: string[];
  cleanup: () => void;
  isActive?: () => boolean;
  context?: GuardMessageContext;
}

export class GuardManager {
  private stopped = false;
  private readonly tasks = new Map<string, GuardTask>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly subscriptions: GuardSubscriptions;

  private readonly history: GuardHistory;

  constructor(private readonly deps: GuardDeps) {
    this.subscriptions = new GuardSubscriptions(
      deps,
      () => this.stopped,
      this.scan.bind(this),
      this.removeRecipient.bind(this),
    );
    this.history = new GuardHistory(deps, () => this.stopped);
  }

  observe(msg: NormalizedMessage) {
    this.history.observe(msg);
  }

  matches(msg: NormalizedMessage): string[] {
    if (
      msg.chatType === 'p2p' ||
      msg.mentionAll ||
      msg.senderId === this.deps.channel.botIdentity?.openId
    )
      return [];

    const raw = msg.raw as { sender?: { sender_type?: string } } | undefined;
    if (
      msg.senderType === 'bot' ||
      raw?.sender?.sender_type === 'app' ||
      raw?.sender?.sender_type === 'bot'
    )
      return [];

    const enabled = this.deps.store.enabled(msg.chatId);
    return enabled.filter((id) => msg.mentions.some((m) => m.openId === id));
  }

  command(args: string, ctx: CommandContext) {
    return this.subscriptions.command(args, ctx);
  }

  private removeRecipient(chatId: string, userId: string) {
    for (const task of this.tasks.values()) {
      if (task.message.chatId !== chatId) continue;

      task.recipients = task.recipients.filter((id) => id !== userId);
      if (this.activeRecipients(task).length === 0) task.cleanup();
    }
  }

  accept(msg: NormalizedMessage): boolean {
    const recipients = this.matches(msg);
    if (!recipients.length || this.stopped) return false;

    this.enqueue(msg, recipients);
    return true;
  }

  private enqueue(message: NormalizedMessage, recipients: string[]): void {
    const key = guardKey(message.chatId, message.messageId);
    if (this.deps.store.completed(message.chatId, message.messageId)) return;

    const existing = this.tasks.get(key);
    if (existing) {
      existing.recipients = [...new Set([...existing.recipients, ...recipients])];
      return;
    }

    const task = {
      message,
      recipients,
      cleanup: startPendingReaction(this.deps.channel, message.messageId, 'OnIt'),
    };
    this.tasks.set(key, task);

    const previous = this.queues.get(message.chatId) ?? Promise.resolve();
    const queued = previous
      .then(async () => {
        // History tasks are added before this gate releases live traffic.
        await this.subscriptions.waitForScans(message.chatId);
        await this.execute(task);
      })
      .catch((err) => log.fail('guard', err, { messageId: message.messageId }))
      .finally(() => {
        task.cleanup();
        this.tasks.delete(key);
        if (this.queues.get(message.chatId) === queued) this.queues.delete(message.chatId);
      });

    this.queues.set(message.chatId, queued);
  }

  private activeRecipients(task: GuardTask): string[] {
    return this.stopped || task.isActive?.() === false
      ? []
      : task.recipients.filter((id) => this.deps.store.get(task.message.chatId, id)?.enabled);
  }

  private async execute(task: GuardTask): Promise<void> {
    const { channel, controls, store, sessions, workspaces, runAgent } = this.deps;
    const msg = task.message;
    if (!this.activeRecipients(task).length || store.completed(msg.chatId, msg.messageId)) return;
    if (!canUseGroup(controls.profileConfig, controls, msg.chatId, msg.senderId).ok) return;

    const [item] = await fetchFeishuMessageItems(channel, msg.messageId);
    if (!item?.message_id) throw new Error('无法确认原消息状态');
    if (item.deleted) return;

    const message = {
      ...msg,
      threadId: item.thread_id ?? msg.threadId,
      rootId: item.root_id ?? msg.rootId,
    };
    const knownScope = existingRootTopicScope({ chatId: msg.chatId, rootId: message.rootId, sessions });
    const scope =
      knownScope ??
      (message.threadId
        ? `${message.chatId}:${message.threadId}`
        : rootTopicScope(message.chatId, message.messageId));
    if (!message.threadId) sessions.markTopicRoot(scope);

    if (!workspaces.cwdFor(scope)) {
      const cwd =
        workspaces.cwdFor(msg.threadId ? `${msg.chatId}:${msg.threadId}` : msg.chatId) ??
        workspaces.cwdFor(msg.chatId);
      if (cwd) workspaces.setCwd(scope, cwd);
    }

    const instructions: string[] = [];
    const contextMessages: AgentRunContextMessage[] = [];
    let started = false;
    const result = await runAgent({
      message,
      scopeId: scope,
      mode: 'topic',
      stage: 'guard',
      sendOpts: { replyTo: msg.messageId, replyInThread: true },
      instructions,
      contextMessages,
      pendingReaction: false,
      beforeRun: async () => {
        const recipients = this.activeRecipients(task);
        if (!recipients.length || store.completed(msg.chatId, msg.messageId)) return false;

        started = !(await this.history.answered(message, recipients));
        let active = this.activeRecipients(task);
        if (!started || !active.length) return false;

        if (!message.threadId) {
          const context = task.context ?? this.history.createMessageContext(msg.chatId);
          const exclude = new Set([msg.messageId]);
          if (msg.replyToMessageId) exclude.add(msg.replyToMessageId);

          contextMessages.push(
            ...(await context.before(Number(item.create_time) || msg.createTime, exclude)),
          );
          active = this.activeRecipients(task);
          if (!active.length) return false;
        }

        instructions.push(
          `守护模式：你正在协助群成员 ${active.join('、')} 回应原消息发送者。请结合消息、引用和附件给出实质性答复；以 Bot 身份发言，不假称本人。最终答复由 bridge 发送并添加 @，无需另行发送聊天消息。`,
        );
        instructions.push(
          `上下文信息不足时，先结合现有资料和可用工具查找信息，完成信息足够、可以独立执行的部分；不要猜测关键事实。本轮执行结束时，在最终回复中汇报已完成内容，将受阻部分标为“待补充信息”，列出具体缺少的信息及其影响，并明确请原消息发送者 ${msg.senderId} 补充；无法确定派发者时，直接请该任务对应的被守护成员（${active.join('、')}）补充。不得将受阻任务描述为已完成。`,
        );
        instructions.push(
          `将所有信息补充请求集中在一个段落，标题独占一行，固定为“**待补充信息：**”，使用 Markdown 加粗。标题下每个待补充信息项独占一行，格式为“- [[at:OPEN_ID]]：需要补充的内容”。例如：\n**待补充信息：**\n- [[at:${msg.senderId}]]：请补充相识日期和城市。\n无法确定派发者时，用该任务对应被守护成员的标记（${active.map((id) => `[[at:${id}]]`).join(' ')}）。同一个人对应多项问题时，每项前都要写标记；不要在每项重复标题，不要仅写姓名或“原消息发送者”。bridge 会将标记转换为真实 @。`,
        );
        return true;
      },
      shouldSendReply: (outcome) => !outcome.error && this.activeRecipients(task).length > 0,
      resolveCompletionMentions: () => [...new Set([...this.activeRecipients(task), msg.senderId])],
      onProgress: (id) => store.progress(id),
    });

    if (result.replyMessageId && !result.error) store.complete(msg.chatId, msg.messageId);
    if (this.activeRecipients(task).length && (result.error || (started && !result.replyMessageId))) {
      throw new Error(result.error ?? 'Agent 未发送正式答复');
    }
  }

  private async scan(
    chatId: string,
    userId: string,
    before: number,
    isActive: () => boolean,
  ): Promise<void> {
    const items = await this.history.list('chat', chatId, 100, undefined, before);
    const context = this.history.createMessageContext(chatId, items);
    const candidates: NormalizedMessage[] = [];
    let incomplete = false;

    for (const item of items.reverse()) {
      if (!isActive()) return;
      if (item.deleted || !item.message_id) continue;

      try {
        const msg = await normalizeHistoryMessage(this.deps.channel, item, chatId);
        if (msg.mentionedBot && msg.content.trim().startsWith('/')) continue;
        if (!this.matches(msg).includes(userId) || this.deps.store.completed(chatId, msg.messageId))
          continue;

        candidates.push(msg);
      } catch (err) {
        incomplete = true;
        log.fail('guard', err, { messageId: item.message_id, stage: 'history-candidate' });
      }
    }

    // Execute the historical snapshot before releasing live messages waiting on this scan.
    for (const msg of candidates) {
      if (!isActive()) return;

      const key = guardKey(chatId, msg.messageId);
      if (this.tasks.has(key)) continue;

      const task = {
        message: msg,
        recipients: this.matches(msg),
        isActive,
        context,
        cleanup: startPendingReaction(this.deps.channel, msg.messageId, 'OnIt'),
      };
      this.tasks.set(key, task);

      try {
        await this.execute(task);
      } catch (err) {
        incomplete = true;
        log.fail('guard', err, { messageId: msg.messageId });
      } finally {
        task.cleanup();
        this.tasks.delete(key);
      }
    }

    if (incomplete) throw new Error('部分消息或回复证据读取失败');
  }

  stop(): void {
    this.stopped = true;

    for (const task of this.tasks.values()) task.cleanup();
  }

  async flush(): Promise<void> {
    await Promise.all([this.subscriptions.waitForScans(), ...this.queues.values()]);
    await this.deps.store.flush();
  }
}

export async function handleGuard(args: string, ctx: CommandContext): Promise<void> {
  if (!ctx.guard) throw new Error('guard manager is unavailable');
  await ctx.guard.command(args, ctx);
}
