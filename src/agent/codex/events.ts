import type { Turn, Wire } from '../transport';
import type { AgentEvent, AgentRunOptions } from '../types';

export async function handleServerRequest(
  turn: Pick<Turn, 'approve'>,
  method: string,
  params: Wire,
  sandbox: AgentRunOptions['sandbox'],
) {
  // 单次命令或文件审批不能扩大整个回合的权限。
  if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
  if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval')
    return;

  const { command, cwd, reason, grantRoot } = params;
  const approved =
    sandbox === 'danger-full-access' &&
    (await turn.approve(JSON.stringify({ method, command, cwd, reason, grantRoot })));

  return { decision: approved ? 'accept' : 'decline' };
}

export function handleTurnCompleted(turn: Turn, params: Wire) {
  const { status, error } = params.turn;
  // 失败交给 runTurn 统一生成错误事件，避免额外发送完成事件。
  if (status === 'failed') throw Error(error?.message ?? 'Codex failed');

  turn.emit({
    type: 'done',
    threadId: params.threadId,
    terminationReason: turn.signal.aborted || status === 'interrupted' ? 'interrupted' : 'normal',
  });
}

const toolTypes = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'collabAgentToolCall',
]);

export function translateCodexNotification(method: string, params: Wire): AgentEvent | undefined {
  switch (method) {
    case 'item/agentMessage/delta':
      return { type: 'text', delta: params.delta, messageId: params.itemId };

    case 'item/reasoning/summaryTextDelta':
      return { type: 'thinking', delta: params.delta };

    case 'thread/tokenUsage/updated': {
      // 使用最近一次用量，避免将线程累计值重复计入本轮。
      const usage = params.tokenUsage?.last;
      if (!usage) return;

      return {
        type: 'usage',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        reasoningOutputTokens: usage.reasoningOutputTokens,
      };
    }

    case 'item/started':
    case 'item/completed': {
      const { item } = params;
      // 阶段可能到 completed 才确定，完整正文也可能修正此前的增量。
      if (item?.type === 'agentMessage' && item.id) {
        const { id, phase } = item;
        const message = {
          id,
          ...(['commentary', 'partial_answer', 'final_answer'].includes(phase) ? { phase } : {}),
        };
        if (method === 'item/started') return { type: 'message_start', ...message };
        return { type: 'message_end', ...message, text: item.text };
      }

      if (!toolTypes.has(item?.type)) return;

      if (method === 'item/started')
        return {
          type: 'tool_use',
          id: item.id,
          name: item.tool ?? item.type,
          input: item.command ?? item.arguments ?? item.changes ?? item.query,
        };

      return {
        type: 'tool_result',
        id: item.id,
        output: item.aggregatedOutput ?? JSON.stringify(item.result ?? item.error ?? item.changes ?? ''),
        isError: item.status === 'failed',
      };
    }
  }
}
