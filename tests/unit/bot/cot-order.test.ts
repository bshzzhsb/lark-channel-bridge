import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentEvent } from '@/agent/types';
import { consumeCotEvents, CotPublisher } from '@/bot/cot';
import type { CotEvent } from '@/bot/cot/types';

async function startPublisher() {
  const batches: CotEvent[][] = [];
  const client = {
    create: async () => ({ cot_id: 'cot', message_id: 'message' }),
    update: vi.fn(async (_ref: unknown, events: readonly CotEvent[]) => {
      batches.push([...events]);
    }),
    complete: vi.fn(async () => {}),
  };
  const publisher = new CotPublisher({
    client,
    chatId: 'chat',
    originMessageId: 'origin',
    inputPreview: 'test',
  });
  await publisher.start({ scope: 'chat', runId: 'run' });
  return { publisher, client, batches };
}

async function* stream(events: AgentEvent[]) {
  yield* events;
  yield { type: 'done', terminationReason: 'normal' } as const;
}

function expectOrdered(events: CotEvent[]) {
  for (let i = 1; i < events.length; i++) {
    expect(events[i]!.timestamp).toBeGreaterThan(events[i - 1]!.timestamp);
  }
}

describe('CoT event order', () => {
  afterEach(() => vi.useRealTimers());

  it('preserves Chinese characters even if equal timestamps are returned in reverse order', async () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const { publisher, batches } = await startPublisher();
    const text = '我会先复查上一轮的任务，再把链接补到原表。';
    await consumeCotEvents(
      stream([
        { type: 'message_start', id: 'progress', phase: 'commentary' },
        ...[...text].map((delta) => ({ type: 'text' as const, messageId: 'progress', delta })),
        { type: 'message_end', id: 'progress' },
      ]),
      publisher,
      {
        detail: 'brief',
      },
    );

    const events = batches.flat();
    const replay = [...events].reverse().sort((a, b) => a.timestamp - b.timestamp);
    const deltas = replay
      .filter((e) => e.event_type === 'TEXT_MESSAGE_CONTENT')
      .map((e) => JSON.parse(e.content).delta);
    expect(deltas.join('')).toBe(text);
    expect(deltas).toHaveLength(1);
    expectOrdered(events);
  });

  it('drains pending text after a slow update and before completion despite clock rollback', async () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const { publisher, client, batches } = await startPublisher();
    let release!: () => void;
    client.update.mockImplementationOnce(async (_ref, events) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      batches.push([...events]);
    });

    publisher.enqueue('TEXT_MESSAGE_START', { messageId: 'm', role: 'assistant' });
    publisher.enqueueDelta('TEXT_MESSAGE_CONTENT', 'm', '核对');
    await vi.advanceTimersByTimeAsync(600);
    vi.setSystemTime(1699999999000);
    publisher.enqueueDelta('TEXT_MESSAGE_CONTENT', 'm', '日志');
    const finishing = publisher.finish('done');
    expect(client.update).toHaveBeenCalledTimes(1);
    expect(client.complete).not.toHaveBeenCalled();

    release();
    await finishing;
    expect(batches).toHaveLength(2);
    const events = batches.flat();
    expectOrdered(events);
    expect(
      events
        .filter((e) => e.event_type === 'TEXT_MESSAGE_CONTENT')
        .map((e) => JSON.parse(e.content).delta),
    ).toEqual(['核对', '日志']);
    expect(client.complete).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps reasoning blocks separate across tools and preserves long chunks', async () => {
    vi.useFakeTimers({ now: 1700000000000 });
    const { publisher, batches } = await startPublisher();
    const long = '字'.repeat(1199) + '📋结尾';
    await consumeCotEvents(
      stream([
        { type: 'thinking', delta: '先' },
        { type: 'thinking', delta: '读取' },
        { type: 'tool_use', id: 'read', name: 'read', input: {} },
        { type: 'tool_result', id: 'read', output: 'ok', isError: false },
        { type: 'thinking', delta: '再核对' },
        { type: 'message_end', id: 'long', phase: 'commentary', text: long },
      ]),
      publisher,
      { detail: 'brief' },
    );

    const events = batches.flat();
    const reasoning = events
      .filter((e) => e.event_type === 'REASONING_MESSAGE_CONTENT')
      .map((e) => JSON.parse(e.content));
    expect(reasoning.map((r) => r.delta)).toEqual(['先读取', '再核对']);
    expect(reasoning[0].messageId).not.toBe(reasoning[1].messageId);
    const parts = events
      .filter((e) => e.event_type === 'TEXT_MESSAGE_CONTENT')
      .map((e) => JSON.parse(e.content).delta);
    expect(parts).toEqual(['字'.repeat(1199), '📋结尾']);
    expectOrdered(events);
  });
});
