import type { LarkChannel } from '@larksuite/channel';

import { randomUUID } from 'node:crypto';

import type { AgentRunResult, CommandContext } from '@/commands';
import { log } from '@/core/logger';
import { canUseGroup } from '@/policy/access';

import { startPendingReaction } from '../reaction';
import { replyOptions } from '../reply-placement';
import { commandSessionCatalogIdentity } from '../session-catalog-identity';
import { rootTopicScope } from '../topic-scope';
import {
  buildAnalysisPrompt,
  buildTaskPrompt,
  completionRecipients,
  oneLineTitle,
  parseAnalysis,
} from './analysis';
import { fetchOnboardSnapshot } from './snapshot';

export { fetchOnboardSnapshot } from './snapshot';

export async function handleOnboard(_args: string, ctx: CommandContext): Promise<void> {
  if (ctx.msg.chatType !== 'p2p' && !ctx.msg.mentionedBot) return;
  if (ctx.msg.chatType === 'p2p') {
    await ctx.channel.send(
      ctx.msg.chatId,
      { markdown: '请在群里 @bot 使用 `/onboard`。' },
      {
        replyTo: ctx.msg.messageId,
        replyInThread: ctx.chatMode === 'topic',
      },
    );
    return;
  }
  if (!ctx.runAgent) throw new Error('shared agent runner is unavailable');
  const clearPendingReaction = startPendingReaction(ctx.channel, ctx.msg.messageId, 'OnIt');

  const inTopic = ctx.scope !== ctx.msg.chatId || Boolean(ctx.msg.threadId);
  const analysisInThread = replyOptions(ctx.controls.cfg, ctx.msg, inTopic).replyInThread;
  const opensTopic = !inTopic && analysisInThread;
  const analysisScope = opensTopic ? rootTopicScope(ctx.msg.chatId, ctx.msg.messageId) : ctx.scope;
  const runMode = opensTopic || inTopic ? 'topic' : 'group';
  let unsentSummary: string | undefined;
  try {
    const snapshot = await fetchOnboardSnapshot(ctx);
    if (!ctx.workspaces.cwdFor(analysisScope)) {
      const inheritedCwd = ctx.workspaces.cwdFor(ctx.scope) ?? ctx.workspaces.cwdFor(ctx.msg.chatId);
      if (inheritedCwd) ctx.workspaces.setCwd(analysisScope, inheritedCwd);
    }
    if (opensTopic) ctx.sessions.markTopicRoot(analysisScope);
    resetOnboardSession(ctx, analysisScope);
    const analysisRun = await ctx.runAgent({
      message: ctx.msg,
      scopeId: analysisScope,
      mode: runMode,
      prompt: buildAnalysisPrompt(ctx, snapshot),
      access: 'read-only',
      reply: 'silent',
      persistSession: false,
      stage: 'onboard-analysis',
      sendOpts: { replyTo: ctx.msg.messageId, replyInThread: analysisInThread },
      cot: { stepName: 'onboarding', inputPreview: '/onboard', onCreated: clearPendingReaction },
    });
    if (analysisRun.error) throw new Error(analysisRun.error);
    const analysis = parseAnalysis(analysisRun.finalText ?? '');
    await retainOnboardSession(ctx, analysisScope, runMode, analysisRun);
    const summary =
      analysis.summary.trim() ||
      (analysis.tasks.length > 0 ? '识别到以下需要你处理的事项。' : '目前没有发现需要你处理的事情。');
    const analysisReply =
      analysis.tasks.length > 0
        ? `${summary}\n\n${analysis.tasks.map((task) => `- ${task.action.replace(/\r?\n/g, '\n  ')}`).join('\n')}`
        : summary;
    unsentSummary = analysisReply;
    await sendOnboardSummary(ctx.channel, analysisReply, {
      replyTo: ctx.msg.messageId,
      replyInThread: analysisInThread,
    });
    unsentSummary = undefined;
    if (analysis.tasks.length === 0) return;

    const title = oneLineTitle(analysis.title || analysis.tasks.map((task) => task.action).join('；'));
    const taskPrompt = buildTaskPrompt(ctx, snapshot, analysis, title);
    const taskRun = await ctx.runAgent({
      message: ctx.msg,
      scopeId: analysisScope,
      mode: runMode,
      prompt: taskPrompt,
      access: 'profile',
      stage: 'onboard-task',
      sendOpts: { replyTo: ctx.msg.messageId, replyInThread: analysisInThread },
      cot: { onCreated: clearPendingReaction },
      completionMentions: completionRecipients(ctx, snapshot, analysis),
      sessionAnchor: {
        title,
        fallbackMessage: `${title}\n\n正在处理。${snapshot.failedThreads ? `（${snapshot.failedThreads} 个话题读取失败，分析范围可能不完整。）` : ''}`,
        placement: 'current',
      },
    });
    if (taskRun.error && !taskRun.errorReported) throw new Error(taskRun.error);
  } catch (err) {
    const reason = onboardFailureReason(err);
    log.fail('onboard', err, { chatId: ctx.msg.chatId, reason });
    const failureReply = unsentSummary
      ? `分析已完成，结果如下：\n\n${unsentSummary}\n\n⚠️ 分析结果的发送确认失败：${reason}。此次未启动待办执行。`
      : `❌ /onboard 失败：${reason}`;
    await ctx.channel.send(
      ctx.msg.chatId,
      { markdown: failureReply },
      {
        replyTo: ctx.msg.messageId,
        replyInThread: analysisInThread,
      },
    );
  } finally {
    clearPendingReaction();
  }
}

/** Reuse the same UUID after a transport timeout: the first request may have succeeded. */
async function sendOnboardSummary(
  channel: LarkChannel,
  summary: string,
  opts: { replyTo: string; replyInThread?: boolean },
): Promise<void> {
  const data = {
    msg_type: 'post' as const,
    content: JSON.stringify({ zh_cn: { title: '', content: [[{ tag: 'md', text: summary }]] } }),
    reply_in_thread: opts.replyInThread,
    uuid: randomUUID(),
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await channel.rawClient.im.v1.message.reply({
        path: { message_id: opts.replyTo },
        data,
      });
      if (result.code !== undefined && result.code !== 0) {
        throw new Error(`发送分析结果失败：${result.msg ?? result.code}（错误码 ${result.code}）`);
      }
      if (!result.data?.message_id?.trim()) throw new Error('发送分析结果未返回消息回执');
      log.info('onboard', 'summary-sent', { messageId: result.data.message_id, attempt: attempt + 1 });
      return;
    } catch (err) {
      const error = err as { code?: string; response?: { status?: number }; message?: string } | null;
      const transient =
        ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(error?.code ?? '') ||
        /timeout|timed out|fetch failed/i.test(error?.message ?? '') ||
        (error?.response?.status ?? 0) >= 500 ||
        error?.response?.status === 429;
      if (attempt >= 1 || !transient) throw err;
      log.warn('onboard', 'summary-send-retry', { attempt: attempt + 1, reason: error?.message });
    }
  }
}

function onboardFailureReason(err: unknown): string {
  const response = (err as { response?: { data?: { code?: unknown; msg?: unknown } } } | null)?.response;
  const data = response?.data;
  const message =
    typeof data?.msg === 'string' && data.msg
      ? data.msg
      : err instanceof Error
        ? err.message
        : String(err);
  const code = typeof data?.code === 'number' ? `（错误码 ${data.code}）` : '';
  if (message.includes('im:message.group_msg')) {
    return `无法读取群历史消息：应用缺少 im:message.group_msg 权限${code}。请在飞书开放平台的应用「权限管理」中开启「获取群组中所有消息」，并在「版本管理与发布」中发布新版本，审批生效后重试 /onboard。`;
  }
  return `${message}${code}`;
}

function resetOnboardSession(ctx: CommandContext, scope: string): void {
  ctx.activeRuns.interrupt(scope);
  const catalog = ctx.sessionCatalog;
  if (catalog) {
    for (const entry of catalog.entries()) {
      if (entry.scopeId === scope && entry.status === 'active') catalog.archiveActive(entry);
    }
  }
  ctx.sessions.clear(scope);
}

async function retainOnboardSession(
  ctx: CommandContext,
  scope: string,
  mode: CommandContext['chatMode'],
  run: AgentRunResult,
): Promise<void> {
  const isClaude = ctx.controls.profileConfig.agentKind === 'claude';
  const sessionId = isClaude ? run.sessionId : run.threadId;
  if (!sessionId) throw new Error('agent 未提供可恢复的会话');
  // Analysis runs read-only, while the task and later replies use profile
  // access. Register the same agent session under that next-run policy.
  const identity = await commandSessionCatalogIdentity({
    msg: ctx.msg,
    scope,
    mode,
    workspaces: ctx.workspaces,
    controls: ctx.controls,
    access: canUseGroup(ctx.controls.profileConfig, ctx.controls, ctx.msg.chatId, ctx.msg.senderId),
  });
  if (!identity) throw new Error('无法保存 onboarding 会话');
  if (isClaude) ctx.sessions.set(scope, sessionId, run.cwdRealpath ?? identity.cwdRealpath);
  if (!isClaude && !ctx.sessionCatalog) throw new Error('无法保存 Codex 会话');
  ctx.sessionCatalog?.upsertActive({
    ...identity,
    ...(isClaude ? { sessionId } : { threadId: sessionId }),
  });
}
