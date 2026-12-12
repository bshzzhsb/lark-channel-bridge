import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import type { AgentEvent } from '../types';

// SDK 同时推送增量和完整消息。按内容类型去重，避免仅收到思考增量时丢掉正文。
export function createEventTranslator() {
  const streamed = new Set<'text' | 'thinking'>();
  let messageId: string | undefined;
  return function* translate(msg: SDKMessage): Generator<AgentEvent> {
    if (msg.type === 'stream_event' && msg.event.type === 'message_start') {
      messageId = msg.event.message.id;
      streamed.clear();
      yield { type: 'message_start', id: messageId };
      return;
    }

    if (msg.type === 'stream_event' && msg.event.type === 'content_block_delta') {
      const delta = msg.event.delta;
      if (delta.type === 'text_delta') {
        streamed.add('text');
        yield { type: 'text', delta: delta.text, ...(messageId ? { messageId } : {}) };
      }
      if (delta.type === 'thinking_delta') {
        streamed.add('thinking');
        yield { type: 'thinking', delta: delta.thinking };
      }
      return;
    }

    if (msg.type === 'result' && msg.is_error)
      throw Error(msg.subtype === 'success' ? msg.result : msg.errors.join('\n'));

    // SDK 可能只返回完整 assistant，也可能在增量之后补发完整内容。
    const id = msg.type === 'assistant' ? (msg.message.id ?? messageId) : undefined;
    if (id && !messageId) yield { type: 'message_start', id };
    const text: string[] = [];
    for (const event of translateEvent(msg)) {
      if (event.type === 'text') {
        text.push(event.delta);
        if (!streamed.has('text')) yield id ? { ...event, messageId: id } : event;
      } else if (event.type !== 'thinking' || !streamed.has('thinking')) {
        yield event;
      }
    }
    if (msg.type === 'assistant') {
      if (id) yield { type: 'message_end', id, text: text.join('') || undefined };
      messageId = undefined;
      streamed.clear();
    }
  };
}

export function* translateEvent(evt: SDKMessage): Generator<AgentEvent> {
  if (!evt) return;
  if (evt.type === 'system' && evt.subtype === 'init') {
    yield {
      type: 'system',
      sessionId: evt.session_id,
      cwd: evt.cwd,
      model: evt.model,
    };
    return;
  }

  if (evt.type === 'assistant' && evt.message?.content) {
    for (const block of evt.message.content) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        yield { type: 'text', delta: block.text };
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        yield { type: 'thinking', delta: block.thinking };
      } else if (block.type === 'tool_use' && block.id && block.name) {
        yield { type: 'tool_use', id: block.id, name: block.name, input: block.input };
      }
    }
    return;
  }

  if (evt.type === 'user' && Array.isArray(evt.message?.content)) {
    for (const block of evt.message.content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        const output = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
        yield {
          type: 'tool_result',
          id: block.tool_use_id,
          output,
          isError: block.is_error === true,
        };
      }
    }
    return;
  }

  if (evt.type === 'result') {
    // result 是整轮答案，不是要追加到 assistant 文本末尾的又一个分片。
    if (evt.subtype === 'success' && evt.result?.trim()) {
      yield { type: 'final_text', content: evt.result };
    }

    if (evt.usage) {
      yield {
        type: 'usage',
        inputTokens: evt.usage.input_tokens,
        outputTokens: evt.usage.output_tokens,
        cachedInputTokens: evt.usage.cache_read_input_tokens,
        costUsd: evt.total_cost_usd,
      };
    }
    yield { type: 'done', sessionId: evt.session_id, terminationReason: 'normal' };
  }
}
