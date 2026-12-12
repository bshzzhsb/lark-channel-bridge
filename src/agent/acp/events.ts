import type { Turn, Wire } from '../transport';
import type { AgentEvent, AgentRunOptions } from '../types';
import type { AcpSession } from './types';

export function translateSessionUpdate(update: Wire): AgentEvent | undefined {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const delta = update.content?.text;
      if (!delta) return;
      if (update.sessionUpdate === 'agent_thought_chunk') return { type: 'thinking', delta };
      return { type: 'text', delta, ...(update.messageId ? { messageId: update.messageId } : {}) };
    }

    case 'tool_call':
      return {
        type: 'tool_use',
        id: update.toolCallId,
        name: update.title ?? update.kind,
        input: update.rawInput,
      };

    case 'tool_call_update':
      if (!['completed', 'failed'].includes(update.status)) return;
      return {
        type: 'tool_result',
        id: update.toolCallId,
        output: JSON.stringify(update.rawOutput ?? update.content ?? ''),
        isError: update.status === 'failed',
      };
  }
}

async function handlePermissionRequest(
  params: Wire,
  turn: Turn | undefined,
  sandbox: AgentRunOptions['sandbox'],
) {
  // 只允许本轮授权。即使服务端提供永久授权，卡片点击也不能扩大权限范围。
  const once = params.options?.find((item: Wire) => item.kind === 'allow_once');
  const allow =
    once &&
    turn &&
    sandbox === 'danger-full-access' &&
    (await turn.approve(JSON.stringify(params.toolCall)));

  return {
    outcome: allow ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' },
  };
}

export function createSessionHandler(
  session: Pick<AcpSession, 'id' | 'state' | 'turn' | 'onConfigUpdate'>,
  sandbox: AgentRunOptions['sandbox'],
) {
  return async (method: string, params: Wire) => {
    // 同一个连接会跨回合复用，收到事件时再读取当前回合。
    const { id, turn, state } = session;
    if (method === 'session/request_permission') {
      if (params.sessionId !== id) return { outcome: { outcome: 'cancelled' } };
      return handlePermissionRequest(params, turn, sandbox);
    }

    if (method !== 'session/update' || params.sessionId !== id) return;
    const { update } = params;

    // 探测和切换模型期间也可能收到配置更新，此时尚未开始对话。
    if (update.sessionUpdate === 'config_option_update') {
      state.configOptions = update.configOptions;
      session.onConfigUpdate?.();
    }

    if (!turn) return;

    const event = translateSessionUpdate(update);
    if (event) turn.emit(event);
  };
}

// 即使本轮异常结束，也要先上报服务端已经统计的用量。
export function emitPromptResult(turn: Turn, id: string, result: Wire) {
  if (result.usage)
    turn.emit({
      type: 'usage',
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    });

  if (!['end_turn', 'cancelled'].includes(result.stopReason)) throw Error('ACP: ' + result.stopReason);

  turn.emit({
    type: 'done',
    threadId: id,
    terminationReason:
      turn.signal.aborted || result.stopReason === 'cancelled' ? 'interrupted' : 'normal',
  });
}
