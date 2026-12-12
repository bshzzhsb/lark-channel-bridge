import { buildAgentPrompt } from '@/agent/prompt';
import type { CommandContext } from '@/commands';
import onboard from '@/prompts/onboard.json';
import { taskReportInstructions } from '@/prompts/task-report';

import type { OnboardSnapshot } from './snapshot';

interface OnboardTask {
  action: string;
  background: string;
  evidenceMessageIds: string[];
  assignmentMessageIds: string[];
}

interface OnboardAnalysis {
  summary: string;
  title: string;
  tasks: OnboardTask[];
}

export function buildAnalysisPrompt(ctx: CommandContext, snapshot: OnboardSnapshot): string {
  return buildAgentPrompt({
    context: {
      chatId: ctx.msg.chatId,
      chatType: 'group',
      senderId: ctx.msg.senderId,
      ...(ctx.msg.threadId ? { threadId: ctx.msg.threadId } : {}),
      source: 'im',
    },
    instructions: onboard.analysis,
    userInput: JSON.stringify({
      requesterOpenId: ctx.msg.senderId,
      groupName: snapshot.name,
      groupDescription: snapshot.description,
      pinnedMessages: snapshot.pins,
      recentMessages: snapshot.messages,
      failedThreads: snapshot.failedThreads,
    }),
  });
}

function taskAssigners(ctx: CommandContext, snapshot: OnboardSnapshot, task: OnboardTask): string[] {
  const messages = new Map(
    [...snapshot.messages, ...snapshot.pins].map((message) => [message.messageId, message]),
  );
  const recipients = new Set<string>();
  for (const messageId of task.assignmentMessageIds) {
    if (!task.evidenceMessageIds.includes(messageId)) continue;
    const message = messages.get(messageId);
    const senderId = message?.senderType === 'bot' ? undefined : message?.senderId;
    if (senderId && senderId !== ctx.channel.botIdentity?.openId) recipients.add(senderId);
  }
  return [...recipients];
}

export function completionRecipients(
  ctx: CommandContext,
  snapshot: OnboardSnapshot,
  analysis: OnboardAnalysis,
): string[] {
  return [
    ...new Set([
      ctx.msg.senderId,
      ...analysis.tasks.flatMap((task) => taskAssigners(ctx, snapshot, task)),
    ]),
  ];
}

export function buildTaskPrompt(
  ctx: CommandContext,
  snapshot: OnboardSnapshot,
  analysis: OnboardAnalysis,
  title: string,
): string {
  const evidenceIds = new Set(analysis.tasks.flatMap((task) => task.evidenceMessageIds));
  const evidence = [...snapshot.pins, ...snapshot.messages]
    .filter((message) => evidenceIds.has(message.messageId) || message.mentionsRequester)
    .filter(
      (message, index, all) => all.findIndex((other) => other.messageId === message.messageId) === index,
    );
  return buildAgentPrompt({
    context: {
      chatId: ctx.msg.chatId,
      chatType: 'group',
      senderId: ctx.msg.senderId,
      ...(ctx.msg.threadId ? { threadId: ctx.msg.threadId } : {}),
      source: 'im',
    },
    instructions: [...onboard.task, ...taskReportInstructions()],
    userInput: JSON.stringify({
      title,
      tasks: analysis.tasks.map((task) => ({
        ...task,
        assignerOpenIds: taskAssigners(ctx, snapshot, task),
      })),
      groupName: snapshot.name,
      groupDescription: snapshot.description,
      evidence,
      requesterOpenId: ctx.msg.senderId,
    }),
  });
}

export function parseAnalysis(text: string): OnboardAnalysis {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    throw new Error('agent 未返回可解析的待办分析');
  }
  if (!raw || typeof raw !== 'object') throw new Error('agent 待办分析格式错误');
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.tasks)) throw new Error('agent 待办分析缺少 tasks');
  const tasks = obj.tasks.map((value) => {
    if (!value || typeof value !== 'object') throw new Error('agent 待办条目格式错误');
    const task = value as Record<string, unknown>;
    if (typeof task.action !== 'string' || !task.action.trim()) throw new Error('agent 待办缺少 action');
    return {
      action: task.action.trim(),
      background: typeof task.background === 'string' ? task.background : '',
      evidenceMessageIds: Array.isArray(task.evidenceMessageIds)
        ? task.evidenceMessageIds.filter((id): id is string => typeof id === 'string')
        : [],
      assignmentMessageIds: Array.isArray(task.assignmentMessageIds)
        ? task.assignmentMessageIds.filter((id): id is string => typeof id === 'string')
        : [],
    };
  });
  return {
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    title: typeof obj.title === 'string' ? obj.title : '',
    tasks,
  };
}

export function oneLineTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 120) || '处理群聊待办';
}
