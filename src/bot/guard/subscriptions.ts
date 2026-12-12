import type { CommandContext } from '@/commands';
import { log } from '@/core/logger';

import { hasGroupMsgScope } from '../app-scope';
import { addWorkingReaction } from '../reaction';
import { replyOptions } from '../reply-placement';
import { guardKey } from './history';
import type { GuardDeps } from './types';

// 每次重新开启都创建独立标记，已取消的扫描不能再发送完成通知。
export class GuardSubscriptions {
  private readonly scans = new Map<string, Promise<boolean>>();
  private readonly activations = new Map<string, object>();

  constructor(
    private readonly deps: GuardDeps,
    private readonly stopped: () => boolean,
    private readonly scan: (
      chatId: string,
      userId: string,
      before: number,
      isActive: () => boolean,
    ) => Promise<void>,
    private readonly onDisable: (chatId: string, userId: string) => void,
  ) {}

  async waitForScans(chatId?: string) {
    await Promise.all(
      [...this.scans.entries()]
        .filter(([id]) => !chatId || JSON.parse(id)[0] === chatId)
        .map(([, scan]) => scan),
    );
  }

  async command(args: string, ctx: CommandContext): Promise<void> {
    const { channel, controls, store } = this.deps;
    const send = (text: string) =>
      channel.send(
        ctx.msg.chatId,
        { text },
        replyOptions(controls.cfg, ctx.msg, ctx.chatMode === 'topic'),
      );

    if (ctx.msg.chatType === 'p2p') {
      await send('请在群聊中 @bot 使用 /guard。');
      return;
    }

    if (!ctx.msg.mentionedBot || this.stopped()) return;

    const chatId = ctx.msg.chatId;
    const userId = ctx.msg.senderId;
    const action = args.trim().toLowerCase();

    if (action === 'status') {
      const entry = store.get(chatId, userId);
      const scanStatus =
        entry?.enabled && this.scans.has(guardKey(chatId, userId)) ? '历史扫描进行中。' : '';
      await send(`你的守护模式：${entry?.enabled ? '已开启' : '已关闭'}。${scanStatus}`);
      return;
    }

    if (action === 'off') {
      this.activations.delete(guardKey(chatId, userId));
      await store.disable(chatId, userId);

      this.onDisable(chatId, userId);

      await addWorkingReaction(channel, ctx.msg.messageId, 'DONE');
      return;
    }

    if (action && action !== 'on') {
      await send('用法：/guard [on|off|status]');
      return;
    }

    const key = guardKey(chatId, userId);
    const finish = async () => {
      const entry = store.get(chatId, userId);
      if (!this.stopped() && entry?.enabled) {
        await addWorkingReaction(channel, ctx.msg.messageId, 'DONE');
      }
    };

    const granted = await hasGroupMsgScope(channel, controls.cfg.accounts.app.id);
    if (this.stopped()) return;

    if (granted === false) {
      await send(
        '无法开启守护：应用缺少 im:message.group_msg 权限。请在飞书开放平台开启「获取群组中所有消息」，发布新版本并等待审批生效后重试 /guard。',
      );
      return;
    }

    const changed = await store.enable(chatId, userId);
    if (this.stopped()) return;

    const existing = this.scans.get(key);
    if (!changed) {
      if (existing) {
        void existing
          .then(async (ok) => {
            if (ok) await finish();
          })
          .catch((err) => log.fail('guard', err, { stage: 'scan-notice' }));
      } else await finish();
      return;
    }

    const activation = {};
    const before = ctx.msg.createTime || Date.now();
    this.activations.set(key, activation);
    const isActive = () =>
      !this.stopped() &&
      store.get(chatId, userId)?.enabled === true &&
      this.activations.get(key) === activation;

    // A new activation waits for a cancelled scan to release any running task.
    const scan = (existing ?? Promise.resolve())
      .then(async () => {
        if (!isActive()) return false;

        await this.scan(chatId, userId, before, isActive);
        if (!isActive()) return false;

        await finish();
        return true;
      })
      .catch(async (err) => {
        log.fail('guard', err, { chatId, stage: 'history' });
        if (isActive())
          await send(
            `守护已开启，但历史扫描未完成：${errorText(err)}。请 /guard off 后再次 /guard 重试。`,
          );
        return false;
      })
      .finally(() => {
        if (this.scans.get(key) === scan) this.scans.delete(key);
      });

    this.scans.set(key, scan);

    // Commands remain responsive while the scan and subsequent runs complete.
    void scan.catch((err) => log.fail('guard', err, { stage: 'scan-notice' }));
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
