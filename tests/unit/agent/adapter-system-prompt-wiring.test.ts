import { describe, expect, it, vi } from 'vitest';

import { AcpAdapter } from '@/agent/acp/adapter';

import { collect, fixture } from '../../helpers/protocol-cli';

describe.each(['agy', 'doubao', 'trae'] as const)('%s ACP', (kind) => {
  it.each(['normal', 'hang', 'approval', 'exit', 'fail'])(
    'handles %s and routes approval, model and effort',
    async (mode) => {
      const f = await fixture(mode);
      const adapter = new AcpAdapter(kind, f);
      const approve = vi.fn(async () => true);
      adapter.setBotIdentity({ openId: 'ou_bot' });
      try {
        const run = adapter.run({
          cwd: f.cwd,
          prompt: 'hello',
          model: 'beta',
          reasoningEffort: 'high',
          threadId: 'thread1',
          sandbox: 'danger-full-access',
          runId: 'id',
          approve,
        });
        const events = [];
        for await (const e of run.events) {
          events.push(e);
          if (e.type === 'text' && mode === 'hang') await run.stop();
        }
        if (mode === 'fail' || mode === 'exit') {
          expect(events.at(-1)?.type).toBe('error');
          return;
        }
        expect(events.map((e) => e.type)).toEqual([
          'system',
          'thinking',
          'tool_use',
          'tool_result',
          'text',
          'done',
        ]);
        expect(events.at(-1)).toMatchObject({
          terminationReason: mode === 'hang' ? 'interrupted' : 'normal',
        });
        const log = await f.requests();
        expect(log[2]).toMatchObject({ method: 'session/load', params: { sessionId: 'thread1' } });
        expect(log[3].params.value).toBe('beta');
        expect(log[4].params.value).toBe('high');
        expect(log[5].params.prompt[0].text).toContain('ou_bot');
        if (mode === 'approval') {
          expect(approve).toHaveBeenCalledOnce();
          expect(log.at(-1).result.outcome.optionId).toBe('once');
        }
      } finally {
        await adapter.dispose();
      }
    },
  );

  it('discovers current model efforts and does not submit a prompt', async () => {
    const f = await fixture();
    const data = await new AcpAdapter(kind, f).discover(f.cwd, 'beta');
    expect(data.models[1]?.reasoningEfforts).toEqual(['low', 'high']);
    const requests = await f.requests();
    expect(requests.filter((r) => r.argv).map((r) => r.argv[0])).toEqual(['acp']);
    expect(requests.some((r) => r.method === 'session/prompt')).toBe(false);
  });
});

it.each(['early', 'late'])('handles %s ACP model updates during discovery and chat', async (mode) => {
  const f = await fixture(mode);
  const adapter = new AcpAdapter('trae', f);
  try {
    const data = await adapter.discover(f.cwd, 'beta');
    expect(data.models.map((m) => m.id)).toEqual(['alpha', 'beta']);
    expect(data.models[1]?.reasoningEfforts).toEqual(['low', 'high']);

    const run = adapter.run({ cwd: f.cwd, runId: 'probe', prompt: 'hello', model: 'beta' });
    expect(await run.waitForExit(3000)).toBe(true);
    const requests = await f.requests();
    expect(requests.filter((r) => r.method === 'session/set_config_option')).toHaveLength(2);
    expect(requests.at(-1)?.method).toBe('session/prompt');
  } finally {
    await adapter.dispose();
  }
});

it('surfaces ACP startup errors without starting a model command', async () => {
  const f = await fixture('auth-error');
  await expect(new AcpAdapter('doubao', f).discover(f.cwd)).rejects.toThrow('auth_unavailable');
  expect((await f.requests()).filter((r) => r.argv)).toHaveLength(1);
});

it('reuses the active ACP session when a save changes absent options to an empty object', async () => {
  const f = await fixture();
  const adapter = new AcpAdapter('trae', f);
  const opts = { cwd: f.cwd, prompt: 'hello', runId: 'one' };
  try {
    const first = await collect(adapter.run(opts));
    expect(first.at(-1)).toMatchObject({ type: 'done', threadId: 'thread1' });

    const second = await collect(
      adapter.run({
        ...opts,
        runId: 'two',
        threadId: 'thread1',
        agentOptions: {},
      }),
    );
    expect(second.at(-1)).toMatchObject({ type: 'done' });
    const requests = await f.requests();
    expect(requests.filter((r) => r.method === 'initialize')).toHaveLength(1);
    expect(requests.filter((r) => r.method === 'session/prompt')).toHaveLength(2);
  } finally {
    await adapter.dispose();
  }
});
