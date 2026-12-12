import { resolveMessages } from '@/agent/messages';
import type { AgentEvent } from '@/agent/types';
import { toolHeaderText } from '@/card/tool-render';
import type { CotMessagesMode } from '@/config/schema';
import { log } from '@/core/logger';

import type { CotPublisher } from './publisher';

const COT_TOOL_OUTPUT_MAX = 1200;

export async function consumeCotEvents(
  events: AsyncIterable<AgentEvent>,
  publisher: CotPublisher,
  opts: { detail: CotMessagesMode },
): Promise<void> {
  let reasoningMessageId: string | undefined;
  let reasoningMessageIndex = 0;
  let textStepOpen = false;
  let understanding = true;
  let textMessageIndex = 0;
  let sourceMessageId: string | undefined;
  let textMessageId: string | undefined;
  const toolBrief = new Map<string, { name: string; input: unknown }>();
  const finalStepId = `step-process-${publisher.runId}`;

  try {
    for await (const evt of resolveMessages(events)) {
      if (evt.type === 'system' || evt.type === 'usage' || evt.type === 'activity') continue;

      // 开始执行或直接给出结论时，收起最初的“理解用户问题”步骤。
      if (evt.type !== 'thinking' && understanding) {
        closeReasoningIfNeeded();
        closeUnderstanding();
      }

      if (evt.type === 'thinking') {
        closeTextIfNeeded();
        if (!reasoningMessageId) {
          // 工具调用后的推理属于新消息，避免追加到已结束的段落。
          reasoningMessageId = `reasoning-${publisher.runId}-${++reasoningMessageIndex}`;
          publisher.enqueue('REASONING_START', { messageId: reasoningMessageId });
          publisher.enqueue('REASONING_MESSAGE_START', {
            messageId: reasoningMessageId,
            role: 'reasoning',
          });
        }
        publisher.enqueueDelta('REASONING_MESSAGE_CONTENT', reasoningMessageId, evt.delta);
        continue;
      }
      if (evt.type === 'tool_use') {
        closeReasoningIfNeeded();
        closeTextIfNeeded();
        const toolCallId = evt.id;
        const detailed = opts.detail === 'detailed';
        const showSummary = opts.detail === 'brief' || detailed;
        const title = showSummary ? cotBriefToolTitle(evt.name, evt.input, 'running') : '正在调用工具';
        toolBrief.set(toolCallId, { name: evt.name, input: evt.input });
        publisher.enqueue('TOOL_CALL_START', {
          toolCallId,
          icon: showSummary ? cotToolIcon(evt.name) : 'default',
          title,
          toolCallName: showSummary ? evt.name : 'tool',
        });
        if (detailed && evt.input !== undefined) {
          publisher.enqueue('TOOL_CALL_ARGS', {
            toolCallId,
            delta: JSON.stringify(evt.input),
          });
        }
        publisher.enqueue('TOOL_CALL_END', { toolCallId });
        continue;
      }
      if (evt.type === 'tool_result') {
        const detailed = opts.detail === 'detailed';
        const brief = toolBrief.get(evt.id);
        publisher.enqueue('TOOL_CALL_RESULT', {
          messageId: `tool-result-${evt.id}`,
          toolCallId: evt.id,
          role: 'tool',
          content: detailed
            ? truncateCot(evt.output ?? '', COT_TOOL_OUTPUT_MAX)
            : brief
              ? cotBriefToolTitle(brief.name, brief.input, evt.isError ? 'error' : 'done')
              : '工具调用已完成',
        });
        toolBrief.delete(evt.id);
        continue;
      }
      if (evt.type === 'text') {
        closeReasoningIfNeeded();
        if (!textStepOpen) {
          textStepOpen = true;
          publisher.enqueue('STEP_STARTED', {
            stepId: finalStepId,
            stepName: '输出过程',
          });
        }
        if (evt.messageId && evt.messageId !== sourceMessageId) closeTextIfNeeded();
        sourceMessageId = evt.messageId;
        if (!textMessageId) {
          textMessageId = `text-${publisher.runId}-${++textMessageIndex}`;
          publisher.enqueue('TEXT_MESSAGE_START', { messageId: textMessageId, role: 'assistant' });
        }
        publisher.enqueueDelta('TEXT_MESSAGE_CONTENT', textMessageId, evt.delta);
        continue;
      }
      if (evt.type === 'final_text') continue;
      if (evt.type === 'done' || evt.type === 'error') {
        closeReasoningIfNeeded();
        closeTextIfNeeded();
        if (textStepOpen) {
          publisher.enqueue('STEP_FINISHED', {
            stepId: finalStepId,
            stepName: '输出过程',
          });
        }
        if (evt.type === 'error') {
          publisher.enqueue('RUN_ERROR', {
            message: evt.message,
            code: evt.terminationReason ?? 'error',
          });
          await publisher.finish('error');
        } else {
          const status = evt.terminationReason === 'normal' ? 'done' : (evt.terminationReason ?? 'done');
          publisher.enqueue('RUN_FINISHED', {
            threadId: publisher.scope,
            runId: publisher.runId,
            status,
          });
          await publisher.finish(status === 'done' ? 'done' : 'error');
        }
        return;
      }
    }
    closeUnderstanding();
    closeReasoningIfNeeded();
    closeTextIfNeeded();
    await publisher.finish('done');
  } catch (err) {
    log.warn('cot', 'consume-failed', { err: err instanceof Error ? err.message : String(err) });
    await publisher.finish('error');
  }

  function closeUnderstanding(): void {
    if (!understanding) return;
    understanding = false;
    publisher.enqueue('STEP_FINISHED', {
      stepId: `step-understand-${publisher.runId}`,
      stepName: publisher.stepName,
    });
  }

  function closeReasoningIfNeeded(): void {
    if (!reasoningMessageId) return;
    publisher.enqueue('REASONING_MESSAGE_END', { messageId: reasoningMessageId });
    publisher.enqueue('REASONING_END', { messageId: reasoningMessageId });
    reasoningMessageId = undefined;
  }

  function closeTextIfNeeded(): void {
    if (!textMessageId) return;
    publisher.enqueue('TEXT_MESSAGE_END', { messageId: textMessageId });
    textMessageId = undefined;
  }
}

export function cotBriefToolTitle(
  name: string,
  input: unknown,
  status: 'running' | 'done' | 'error' = 'running',
): string {
  return toolHeaderText({ id: 'cot-tool', name, input, status }).replace(/\*\*/g, '');
}

function cotToolIcon(name: string): string {
  const lower = String(name ?? '').toLowerCase();
  if (lower.includes('search') || lower.includes('grep') || lower.includes('rg')) return 'search';
  if (lower.includes('read')) return 'read';
  if (lower.includes('write') || lower.includes('edit')) return 'write';
  if (lower.includes('doc')) return 'doc';
  if (lower.includes('calendar')) return 'calendar';
  if (lower.includes('task')) return 'task';
  if (lower.includes('command') || lower.includes('bash')) return 'bash';
  return 'default';
}

function truncateCot(value: unknown, max: number): string {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}...` : text;
}
