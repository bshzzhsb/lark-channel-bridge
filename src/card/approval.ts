import type { LarkChannel } from '@larksuite/channel';

import { randomUUID } from 'node:crypto';

import type { Approval } from '@/agent/types';
import type { Controls } from '@/commands';
import { canRunAdminCommand } from '@/policy/access';

import { forgetManagedCard, sendManagedCard, updateManagedCard } from './managed';

interface Pending {
  profile: string;
  chat: string;
  actor: string;
  message?: string;
  finish: (ok: boolean) => void;
}

const pending = new Map<string, Pending>();

export function decideApproval(
  id: string,
  controls: Controls,
  chat: string,
  message: string,
  operator: string,
  allow: boolean,
) {
  // 同时核对机器人、聊天和原卡片消息，防止在其他上下文中复用审批请求。
  const entry = pending.get(id);
  if (!entry || entry.profile !== controls.profile || entry.chat !== chat || entry.message !== message)
    return false;
  if (entry.actor !== operator && !canRunAdminCommand(controls.profileConfig, controls, operator).ok)
    return false;

  entry.finish(allow);
  return true;
}

export function approvalCard(
  channel: LarkChannel,
  profile: string,
  chat: string,
  actor: string,
  opts: { replyTo?: string; replyInThread?: boolean },
): Approval {
  return (text, signal) =>
    new Promise((resolve) => {
      if (signal.aborted || text.length > 3500) {
        resolve(false);
        return;
      }

      const id = randomUUID();
      const reject = () => entry.finish(false);
      const timer = setTimeout(reject, 120000);

      const entry: Pending = {
        profile,
        chat,
        actor,
        finish(ok) {
          // 点击、取消和超时可能同时到达，只有首先移除请求的一方能提交结果。
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          signal.removeEventListener('abort', reject);
          resolve(ok);

          const message = entry.message;
          if (message)
            void updateManagedCard(channel, message, {
              schema: '2.0',
              body: { elements: [{ tag: 'markdown', content: ok ? '已允许本次操作' : '已拒绝或超时' }] },
            })
              .catch(() => {})
              .finally(() => forgetManagedCard(message));
        },
      };

      pending.set(id, entry);
      signal.addEventListener('abort', reject, { once: true });

      void sendManagedCard(
        channel,
        chat,
        {
          schema: '2.0',
          body: {
            elements: [
              { tag: 'markdown', content: '**工具审批 · 120 秒后自动拒绝**' },
              { tag: 'div', text: { tag: 'plain_text', content: text } },
              ...[false, true].map((ok) => ({
                tag: 'button',
                text: { tag: 'plain_text', content: ok ? '本次允许' : '拒绝' },
                type: ok ? 'primary' : 'default',
                behaviors: [{ type: 'callback', value: { cmd: 'approval', id, allow: ok } }],
              })),
            ],
          },
        },
        opts,
      )
        .then(({ messageId }) => {
          // 卡片送达前任务可能已经取消，此时仅释放卡片记录。
          if (pending.has(id)) entry.message = messageId;
          else forgetManagedCard(messageId);
        })
        .catch(reject);
    });
}
