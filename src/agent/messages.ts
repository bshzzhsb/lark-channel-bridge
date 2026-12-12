import type { AgentEvent, MessagePhase } from './types';

interface Message {
  id?: string;
  phase?: MessagePhase;
  text: string;
  completed: boolean;
  published: boolean;
}

// 独立回复需要区分进度与答案。内联流则直接展示正文，避免等待模型完成整轮。
export type MessageMode = 'separate' | 'thread' | 'inline';

export async function* resolveMessages(
  events: AsyncIterable<AgentEvent>,
  mode: MessageMode = 'separate',
): AsyncGenerator<AgentEvent> {
  if (mode === 'inline') {
    yield* inlineMessages(events);
    return;
  }

  const messages = new TurnMessages();
  for await (const event of events) {
    // 旧版无消息 ID 的流已直接显示在进度卡片中，不能再发一次。
    if (mode === 'thread' && event.type === 'text' && !event.messageId) {
      yield event;
      continue;
    }

    switch (event.type) {
      case 'message_start':
      case 'message_end':
      case 'text':
        // 暂存正文时仍通知空闲计时器，避免长答案被误判为无响应。
        yield { type: 'activity' };
        yield* messages.accept(event);
        break;
      case 'tool_use':
        yield* messages.beforeTool();
        yield event;
        break;
      case 'final_text':
        messages.result = event.content;
        break;
      case 'done':
      case 'error':
        yield* messages.finish(
          event.type === 'done' &&
            event.terminationReason !== 'interrupted' &&
            event.terminationReason !== 'timeout',
        );
        yield event;
        return;
      default:
        yield event;
    }
  }
  yield* messages.finish(true);
}

// Claude 的非 CoT 卡片直接流式渲染。SDK 只返回 result 时也需要可见正文。
async function* inlineMessages(events: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
  let hasText = false;
  for await (const event of events) {
    if (event.type === 'tool_use') hasText = false;
    if (event.type === 'text' && event.delta) hasText = true;
    if (event.type === 'final_text' && !hasText && event.content) {
      yield { type: 'text', delta: event.content };
    }
    yield event;
    if (event.type === 'done' || event.type === 'error') return;
  }
}

class TurnMessages {
  private readonly items = new Map<string, Message>();
  private anonymous = 0;
  result?: string;

  *accept(
    event: Extract<AgentEvent, { type: 'message_start' | 'message_end' | 'text' }>,
  ): Generator<AgentEvent> {
    const id = event.type === 'text' ? event.messageId : event.id;
    const key = id ? `id:${id}` : `anonymous:${this.anonymous}`;
    let item = this.items.get(key);
    // 如果 ACP 在工具前后复用消息 ID，工具后的分片要另起一段。
    if (!item || (event.type === 'text' && item.published && !item.completed)) {
      item = { id, text: '', completed: false, published: false };
      this.items.set(key, item);
    }

    if (event.type === 'text') {
      if (!item.completed) item.text += event.delta;
      return;
    }

    if (event.phase) item.phase = event.phase;
    if (event.type === 'message_end') {
      if (event.text !== undefined) item.text = event.text;
      item.completed = true;
      if (item.phase === 'commentary') yield* this.publish(item);
    }
  }

  *beforeTool(): Generator<AgentEvent> {
    // ACP 没有阶段标记时，以工具开始作为进度边界。延迟返回的工具结果不能清掉新答案。
    this.anonymous++;
    for (const item of this.items.values()) {
      if (!item.phase || item.phase === 'commentary') yield* this.publish(item);
    }
  }

  private *publish(item: Message): Generator<AgentEvent> {
    if (!item.text || item.published) return;
    item.published = true;
    yield { type: 'text', delta: item.text, messageId: item.id };
  }

  *finish(normal: boolean): Generator<AgentEvent> {
    const remaining = [...this.items.values()].filter((item) => !item.published && item.text.trim());
    if (!normal) {
      for (const item of remaining) yield* this.publish(item);
      return;
    }

    const finals = remaining.filter((item) => item.phase === 'final_answer');
    const explicit = this.result?.trim() ? this.result : undefined;
    const parts: string[] = [];
    const covered = (text: string) =>
      explicit?.includes(text) || finals.some((final) => final.text.includes(text));

    for (const item of remaining) {
      if (item.phase === 'commentary') {
        yield* this.publish(item);
      } else if (item.phase === 'partial_answer') {
        // 有些模型会在最终消息中完整重述部分答案，只保留一份。
        if (!covered(item.text)) parts.push(item.text);
      } else if (item.phase === 'final_answer') {
        if (!parts.includes(item.text)) parts.push(item.text);
      } else if (!explicit && !finals.length) {
        parts.push(item.text);
      } else if (!covered(item.text)) {
        yield* this.publish(item);
      }
    }

    const content = explicit ?? parts.join('\n\n');
    if (content) yield { type: 'final_text', content };
  }
}
