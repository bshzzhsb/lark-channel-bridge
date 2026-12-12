import { handleGuard } from '@/bot/guard';
import { handleOnboard } from '@/bot/onboard';
import { helpCard } from '@/card/templates';
import { log, reportMetric } from '@/core/logger';
import { canRunAdminCommand } from '@/policy/access';

import { handleInvite, handleRemove } from './access';
import { handleAccount } from './account';
import { handleConfig } from './config';
import { handleDoctor } from './doctor';
import { handleMeeting } from './meeting';
import { handleNew } from './new';
import { commandReplyOptions, reply } from './reply';
import { handleResume } from './resume';
import { handleExit, handlePs, handleReconnect, handleStop, handleTimeout } from './runs';
import { handleStatus } from './status';
import type { CommandContext, Handler } from './types';
import { handleCd, handleDoc, handleWs } from './workspace';

export {
  type Controls,
  type CommandContext,
  type AgentRunOptions,
  type AgentRunCotOptions,
  type AgentRunRequest,
  type AgentRunResult,
} from './types';

interface CommandOptions {
  /** Defaults to true. Set false to resume queued messages after this command. */
  clearPending?: boolean;
}

const handlers: Record<string, Handler> = {
  '/new': handleNew,
  '/reset': handleNew,
  '/cd': handleCd,
  '/ws': handleWs,
  '/resume': handleResume,
  '/status': handleStatus,
  '/help': handleHelp,
  '/account': handleAccount,
  '/config': handleConfig,
  '/stop': handleStop,
  '/timeout': handleTimeout,
  '/ps': handlePs,
  '/exit': handleExit,
  '/doctor': handleDoctor,
  '/reconnect': handleReconnect,
  '/doc': handleDoc,
  '/invite': handleInvite,
  '/remove': handleRemove,
  '/meeting': handleMeeting,
  '/onboard': handleOnboard,
  '/guard': handleGuard,
};

const commandOptions: Partial<Record<string, CommandOptions>> = {
  '/onboard': { clearPending: false },
  '/guard': { clearPending: false },
};

function clearCommandPending(cmd: string, ctx: CommandContext): void {
  if (commandOptions[cmd]?.clearPending !== false) ctx.clearPending?.(ctx.scope);
}

/**
 * Commands that can mutate credentials, lifecycle, filesystem reach, or
 * surface sensitive runtime state. Gated by unified access policy; runtime
 * owner is always allowed, while empty admin list means no listed admins.
 */
const ADMIN_COMMANDS = new Set([
  '/account',
  '/config',
  '/ps',
  '/exit',
  '/reconnect',
  '/doctor',
  '/cd',
  '/ws',
  '/invite',
  '/remove',
  // Joining a meeting makes the bot visible to every participant and exposes
  // meeting content to the agent — owner/admin only.
  '/meeting',
]);

function isAdminCommand(cmd: string): boolean {
  return ADMIN_COMMANDS.has(cmd.startsWith('/') ? cmd : `/${cmd}`);
}

export async function tryHandleCommand(ctx: CommandContext): Promise<boolean> {
  const trimmed = ctx.msg.content.trim();
  if (!trimmed.startsWith('/')) return false;
  const parts = trimmed.split(/\s+/);
  const cmd = parts[0] ?? '';
  const args = parts.slice(1).join(' ');
  const h = handlers[cmd];
  if (!h) return false;
  if (
    isAdminCommand(cmd) &&
    !canRunAdminCommand(ctx.controls.profileConfig, ctx.controls, ctx.msg.senderId).ok
  ) {
    log.info('command', 'admin-deny', {
      cmd,
      sender: ctx.msg.senderId.slice(-6),
    });
    await reply(ctx, '❌ 此命令仅管理员可用。');
    clearCommandPending(cmd, ctx);
    return true;
  }
  try {
    await h(args, ctx);
  } catch (err) {
    log.fail('command', err, { cmd });
    reportMetric('command_fail', 1, { step: 'dispatch' });
  } finally {
    clearCommandPending(cmd, ctx);
  }
  return true;
}

/** Invoke a named command handler (e.g. from a card button click). */
export async function runCommandHandler(
  name: string,
  args: string,
  ctx: CommandContext,
): Promise<boolean> {
  const h = handlers[`/${name}`];
  if (!h) return false;
  if (
    isAdminCommand(name) &&
    !canRunAdminCommand(ctx.controls.profileConfig, ctx.controls, ctx.msg.senderId).ok
  ) {
    log.info('command', 'admin-deny', {
      cmd: name,
      sender: ctx.msg.senderId.slice(-6),
      via: 'card',
    });
    // Card actions can't reply naturally (the `msg` is synthesized); the
    // click is silently denied. The button only renders for users who got
    // the original admin card in the first place, so this is an edge case.
    clearCommandPending(`/${name}`, ctx);
    return true;
  }
  try {
    await h(args, ctx);
  } catch (err) {
    log.fail('command', err, { cmd: name });
    reportMetric('command_fail', 1, { step: 'handler' });
  } finally {
    clearCommandPending(`/${name}`, ctx);
  }
  return true;
}

async function handleHelp(_args: string, ctx: CommandContext): Promise<void> {
  const card = helpCard(ctx.agent.displayName);
  await ctx.channel.send(ctx.msg.chatId, { card }, commandReplyOptions(ctx));
}
