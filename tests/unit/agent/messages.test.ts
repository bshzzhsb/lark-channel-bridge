import { describe, expect, it } from 'vitest';

import { translateSessionUpdate } from '@/agent/acp/events';
import { createEventTranslator } from '@/agent/claude/events';
import { translateCodexNotification } from '@/agent/codex/events';
import { resolveMessages } from '@/agent/messages';
import type { AgentEvent } from '@/agent/types';

const done = { type: 'done', terminationReason: 'normal' } as const;
const tool = { type: 'tool_use', id: 'call', name: 'Read', input: {} } as const;

async function transcript(events: AgentEvent[]) {
  const source = async function* () {
    yield* events;
  };
  const progress: string[] = [];
  const answers: string[] = [];
  for await (const event of resolveMessages(source())) {
    if (event.type === 'text') progress.push(event.delta);
    if (event.type === 'final_text') answers.push(event.content);
  }
  return { progress, answers };
}

describe('turn message boundaries', () => {
  it('uses complete Codex items, preserves partial answers across tools and deduplicates retries', async () => {
    const item = (id: string, phase: string, text: string) =>
      translateCodexNotification('item/completed', { item: { type: 'agentMessage', id, phase, text } })!;
    const events = [
      translateCodexNotification('item/started', {
        item: { type: 'agentMessage', id: 'p', phase: 'commentary' },
      })!,
      translateCodexNotification('item/agentMessage/delta', { itemId: 'p', delta: '旧进度' })!,
      item('p', 'commentary', '正在核验'),
      item('a', 'partial_answer', '已核验 112 条。'),
      tool,
      item('b', 'partial_answer', '没有新增。'),
      item('c', 'final_answer', '没有新增。共 628 条。'),
      item('retry', 'final_answer', '没有新增。共 628 条。'),
      done,
    ];
    expect(await transcript(events)).toEqual({
      progress: ['正在核验'],
      answers: ['已核验 112 条。\n\n没有新增。共 628 条。'],
    });
  });

  it('preserves the start phase and corrects interleaved deltas by message ID', async () => {
    expect(
      await transcript([
        { type: 'message_start', id: 'first', phase: 'partial_answer' },
        { type: 'message_start', id: 'second', phase: 'final_answer' },
        { type: 'text', messageId: 'second', delta: '结论' },
        { type: 'text', messageId: 'first', delta: '早期' },
        { type: 'message_end', id: 'second' },
        { type: 'message_end', id: 'first', text: '核验结果' },
        done,
      ]),
    ).toEqual({ progress: [], answers: ['核验结果\n\n结论'] });
  });

  it('retains all untagged ACP paragraphs after tools, even with a late tool result', async () => {
    const chunk = (text: string, messageId?: string) =>
      translateSessionUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
        messageId,
      })!;
    expect(
      await transcript([
        chunk('正在查'),
        chunk('询'),
        tool,
        chunk('第一', 'a'),
        { type: 'tool_result', id: 'call', output: 'ok', isError: false },
        chunk('段', 'a'),
        chunk('第二段', 'b'),
        done,
      ]),
    ).toEqual({ progress: ['正在查询'], answers: ['第一段\n\n第二段'] });
  });

  it('uses the successful Claude SDK result without publishing the answer twice', async () => {
    const translate = createEventTranslator();
    const messages = [
      {
        type: 'assistant',
        message: {
          id: 'p',
          content: [
            { type: 'text', text: '我会检查' },
            { type: 'tool_use', id: 't', name: 'Read' },
          ],
        },
      },
      { type: 'stream_event', event: { type: 'message_start', message: { id: 'a' } } },
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '结' } },
      },
      { type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: '结论' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: '结论。' },
    ];
    const events = messages.flatMap((msg) => [...translate(msg as Parameters<typeof translate>[0])]);
    expect(events.find((e) => e.type === 'text' && e.delta === '结')).toMatchObject({ messageId: 'a' });
    expect(await transcript(events)).toEqual({ progress: ['我会检查'], answers: ['结论。'] });
  });

  it('uses the last uninterrupted ACP text when no message IDs or phases are available', async () => {
    expect(
      await transcript([
        { type: 'text', delta: '查询中' },
        tool,
        { type: 'text', delta: '复查中' },
        { ...tool, id: 'second' },
        { type: 'text', delta: '结论。' },
        { type: 'text', delta: '\n\n详细说明。' },
        done,
      ]),
    ).toEqual({ progress: ['查询中', '复查中'], answers: ['结论。\n\n详细说明。'] });
  });

  it('renders a result-only SDK reply once with inline streaming', async () => {
    async function* source(): AsyncGenerator<AgentEvent> {
      yield { type: 'final_text', content: '结果' };
      yield done;
    }
    const chunks = [];
    for await (const event of resolveMessages(source(), 'inline')) {
      if (event.type === 'text') chunks.push(event.delta);
    }
    expect(chunks).toEqual(['结果']);
  });

  it('does not promote commentary to an answer or publish interrupted text as a success', async () => {
    expect(
      await transcript([{ type: 'message_end', id: 'p', phase: 'commentary', text: '检查中' }, done]),
    ).toEqual({ progress: ['检查中'], answers: [] });
    expect(
      await transcript([
        { type: 'text', delta: '尚未完成' },
        { type: 'done', terminationReason: 'interrupted' },
      ]),
    ).toEqual({ progress: ['尚未完成'], answers: [] });
  });
});
