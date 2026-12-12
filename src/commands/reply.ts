import { replyOptions } from '@/bot/reply-placement';
import { forgetManagedCard, sendManagedCard, updateManagedCard } from '@/card/managed';
import { log, reportMetric } from '@/core/logger';

import type { CommandContext } from './types';

const AUDIT_SAFE_COMMAND_REPLY = '命令已处理。';

/**
 * Send a plain markdown reply, swallowing any send error. Used by command
 * handlers where a failed reply shouldn't bubble up and crash the bot —
 * losing the message is better than dying.
 */
export async function reply(ctx: CommandContext, markdown: string): Promise<void> {
  try {
    await ctx.channel.send(ctx.msg.chatId, { markdown }, commandReplyOptions(ctx));
  } catch (err) {
    log.fail('command', err, { step: 'reply' });
    reportMetric('command_fail', 1, { step: 'reply' });
    if (!isMessageAuditReject(err) || markdown === AUDIT_SAFE_COMMAND_REPLY) return;
    try {
      await ctx.channel.send(
        ctx.msg.chatId,
        { markdown: AUDIT_SAFE_COMMAND_REPLY },
        commandReplyOptions(ctx),
      );
    } catch (fallbackErr) {
      log.fail('command', fallbackErr, { step: 'reply-audit-fallback' });
      reportMetric('command_fail', 1, { step: 'reply-audit-fallback' });
    }
  }
}

export function commandReplyOptions(ctx: CommandContext): { replyTo: string; replyInThread: boolean } {
  return replyOptions(ctx.controls.cfg, ctx.msg, ctx.chatMode === 'topic' || ctx.replyInThread === true);
}

function isMessageAuditReject(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as Record<string, unknown>;
  if (record.code === 230028) return true;
  const message = String(record.message ?? record.msg ?? '');
  return /not pass the audit/i.test(message);
}

// Lark's client holds a local "form just submitted" state for a short
// window after the click that overrides any cardkit.card.update we issue.
// We always wait at least this long before flipping the form card to its
// terminal (success/failure) state. Empirically ~1s is enough; less than
// that and the update gets reverted to the form's pre-submit state.
export const FORM_SETTLE_MS = 1000;

export async function recallMessage(ctx: CommandContext, messageId: string): Promise<void> {
  try {
    await ctx.channel.recallMessage(messageId);
  } catch (err) {
    console.warn('[recall failed]', err);
  }
}

export async function showResultCardInPlace(
  ctx: CommandContext,
  formMsgId: string,
  card: object,
): Promise<void> {
  try {
    await updateManagedCard(ctx.channel, formMsgId, card);
  } catch (err) {
    log.warn('command', 'config-card-update-fallback', { err: String(err) });
    await sendManagedCard(ctx.channel, ctx.msg.chatId, card, commandReplyOptions(ctx)).catch(
      (fallbackErr) =>
        log.warn('command', 'config-card-fallback-send-failed', {
          err: String(fallbackErr),
        }),
    );
  }
  forgetManagedCard(formMsgId);
}

// 卡片提交后先让客户端解锁，后台处理耗时计入等待窗口。
export function waitForFormUnlock() {
  const readyAt = Date.now() + FORM_SETTLE_MS;
  return async () => {
    const remaining = readyAt - Date.now();
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  };
}
