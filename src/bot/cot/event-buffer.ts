import type { CotEvent } from './types';

const MAX_DELTA_LENGTH = 1200;

export type CotDeltaType = 'TEXT_MESSAGE_CONTENT' | 'REASONING_MESSAGE_CONTENT';

interface PendingDelta {
  type: CotDeltaType;
  messageId: string;
  delta: string;
}

/** 每个 CoT 气泡独立维护事件顺序，跨批次保留最后一个时间戳。 */
export class CotEventBuffer {
  private events: CotEvent[] = [];
  private pending?: PendingDelta;
  private lastTimestamp = 0;

  get hasEvents(): boolean {
    return this.events.length > 0 || this.pending !== undefined;
  }

  append(type: string, content: unknown): void {
    // 工具调用和消息边界必须排在此前的文本之后。
    this.commitDelta();
    this.record(type, content);
  }

  appendDelta(type: CotDeltaType, messageId: string, delta: string): void {
    if (this.pending && (this.pending.type !== type || this.pending.messageId !== messageId)) {
      this.commitDelta();
    }

    // 同批次的相邻分片本地拼接，按码点分段，避免截断长文本或拆开 emoji。
    for (const char of delta) {
      if (this.pending && this.pending.delta.length + char.length > MAX_DELTA_LENGTH) {
        this.commitDelta();
      }
      this.pending ??= { type, messageId, delta: '' };
      this.pending.delta += char;
    }
  }

  drain(): CotEvent[] {
    this.commitDelta();
    const batch = this.events;
    this.events = [];
    return batch;
  }

  private commitDelta(): void {
    if (!this.pending) return;
    const { type, messageId, delta } = this.pending;
    this.record(type, { messageId, delta });
    this.pending = undefined;
  }

  private record(type: string, content: unknown): void {
    // 同毫秒内可能收到多个事件，不能依赖接收端对相同时间戳稳定排序。
    this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);
    this.events.push({
      event_type: type,
      content: JSON.stringify(content),
      timestamp: this.lastTimestamp,
    });
  }
}
