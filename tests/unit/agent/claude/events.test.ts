import { describe, expect, it } from 'vitest';

import { createEventTranslator, translateEvent as translateSdkEvent } from '@/agent/claude/events';

// 仅构造每个断言所需的 SDK 消息字段。
function translateEvent(input: unknown) {
  return translateSdkEvent(input as Parameters<typeof translateSdkEvent>[0]);
}

describe('Claude SDK events', () => {
  it('translates system init metadata', () => {
    expect([
      ...translateEvent({
        type: 'system',
        subtype: 'init',
        session_id: 'sess-1',
        cwd: '/repo',
        model: 'sonnet',
      }),
    ]).toEqual([{ type: 'system', sessionId: 'sess-1', cwd: '/repo', model: 'sonnet' }]);
    expect(
      [...translateEvent({ type: 'system', subtype: 'init', session_id: 'sess-1' })][0],
    ).not.toHaveProperty('threadId');
  });

  it('translates assistant text, thinking, and tool_use blocks in order', () => {
    expect([
      ...translateEvent({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'hello' },
            { type: 'thinking', thinking: 'checking' },
            { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'pwd' } },
          ],
        },
      }),
    ]).toEqual([
      { type: 'text', delta: 'hello' },
      { type: 'thinking', delta: 'checking' },
      { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'pwd' } },
    ]);
  });

  it('translates user tool_result blocks including structured output and errors', () => {
    expect([
      ...translateEvent({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' },
            {
              type: 'tool_result',
              tool_use_id: 'tool-2',
              content: [{ type: 'text', text: 'bad' }],
              is_error: true,
            },
          ],
        },
      }),
    ]).toEqual([
      { type: 'tool_result', id: 'tool-1', output: 'ok', isError: false },
      {
        type: 'tool_result',
        id: 'tool-2',
        output: JSON.stringify([{ type: 'text', text: 'bad' }]),
        isError: true,
      },
    ]);
  });

  it('translates result usage before done', () => {
    expect([
      ...translateEvent({
        type: 'result',
        session_id: 'sess-2',
        usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 5 },
        total_cost_usd: 0.1234,
      }),
    ]).toEqual([
      { type: 'usage', inputTokens: 12, outputTokens: 34, cachedInputTokens: 5, costUsd: 0.1234 },
      { type: 'done', sessionId: 'sess-2', terminationReason: 'normal' },
    ]);
    expect([...translateEvent({ type: 'result', session_id: 'sess-2' })][0]).not.toHaveProperty(
      'threadId',
    );
  });

  it('ignores unknown, empty, and incomplete raw events', () => {
    expect([...translateEvent(null)]).toEqual([]);
    expect([
      ...translateEvent({ type: 'assistant', message: { content: [{ type: 'text', text: '' }] } }),
    ]).toEqual([]);
    expect([
      ...translateEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' }] } }),
    ]).toEqual([]);
    expect([...translateEvent({ type: 'system', subtype: 'other' })]).toEqual([]);
  });
});

it('keeps final text when only thinking was streamed', () => {
  const translate = createEventTranslator();
  const events = (msg: unknown) => [...translate(msg as Parameters<typeof translate>[0])];
  events({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'plan' } },
  });
  expect(
    events({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'plan' },
          { type: 'text', text: 'answer' },
        ],
      },
    }),
  ).toEqual([{ type: 'text', delta: 'answer' }]);
});
