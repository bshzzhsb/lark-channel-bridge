import { beforeEach, expect, it, vi } from 'vitest';

import { ClaudeAdapter } from '@/agent/claude/adapter';

import { collect } from '../helpers/protocol-cli';

const query = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query }));
const close = vi.fn();
const adapter = new ClaudeAdapter({
  binary: 'custom-claude',
  larkChannel: { profile: 'work', rootDir: '/tmp/root' },
});
const opts = { cwd: '/tmp', runId: 'id', prompt: 'hello' };
beforeEach(() => {
  vi.clearAllMocks();
});
it('discovers effort per model without sending user input', async () => {
  query.mockReturnValue({
    close,
    supportedModels: async () => [
      { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['high'] },
    ],
  });
  const data = await adapter.discover('/tmp');
  expect(data.models[0]).toMatchObject({ id: 'sonnet', reasoningEfforts: ['high'] });
  expect(close).toHaveBeenCalledOnce();
});
it('uses sdk options, streams partial text once and reports usage', async () => {
  adapter.setBotIdentity({ openId: 'ou_test' });
  query.mockReturnValue({
    close,
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: 's', model: 'sonnet' };
      yield {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
      };
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } };
      yield { type: 'result', session_id: 's', usage: { input_tokens: 3 } };
    },
  });
  const events = await collect(
    adapter.run({
      ...opts,
      sessionId: 's',
      model: 'sonnet',
      reasoningEffort: 'high',
      permissionMode: 'default',
    }),
  );
  expect(events.map((e) => e.type)).toEqual(['system', 'text', 'usage', 'done']);
  const { options } = query.mock.calls[0]![0];
  expect(options).toMatchObject({
    pathToClaudeCodeExecutable: 'custom-claude',
    resume: 's',
    model: 'sonnet',
    effort: 'high',
    systemPrompt: { append: expect.stringContaining('ou_test') },
    env: { LARK_CHANNEL_PROFILE: 'work' },
  });
  expect(await options.canUseTool('Write', {})).toMatchObject({ behavior: 'deny' });
  expect(close).toHaveBeenCalledOnce();
});
it.each([true, false])('propagates SDK failure or incomplete stream %s', async (fail) => {
  query.mockReturnValue({
    close,
    async *[Symbol.asyncIterator]() {
      if (fail) yield { type: 'result', is_error: true, errors: ['failed'] };
    },
  });
  expect(await collect(adapter.run(opts))).toMatchObject([{ type: 'error' }]);
  expect(close).toHaveBeenCalledOnce();
});
it('requires policy cwd', () => expect(() => adapter.run({ ...opts, cwd: undefined })).toThrow(/cwd/));
