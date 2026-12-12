import { describe, expect, it } from 'vitest';

import { CodexAdapter } from '@/agent/codex/adapter';

import { collect, fixture } from '../helpers/protocol-cli';

describe('Codex app server', () => {
  it('discovers paginated models and quota without creating threads', async () => {
    const f = await fixture();
    const adapter = new CodexAdapter({ ...f, profileStateDir: f.cwd });
    const data = await adapter.discover(f.cwd);
    expect(data.models.map((m) => m.id)).toEqual(['alpha', 'beta']);
    expect(data.models[0]?.reasoningEfforts).toEqual(['high']);
    expect(data.accountQuota).toMatchObject({ primary: { usedPercent: 22 } });
    expect((await f.requests()).some((r) => r.method === 'thread/start')).toBe(false);
  });
  it.each([undefined, 'thread1'])(
    'runs and resumes %s with isolated home and policy',
    async (threadId) => {
      const f = await fixture();
      const adapter = new CodexAdapter({
        ...f,
        profileStateDir: f.cwd,
        inheritCodexHome: false,
        larkChannel: { profile: 'work', rootDir: f.cwd },
      });
      adapter.setBotIdentity({ openId: 'ou_bridge' });
      try {
        const events = await collect(
          adapter.run({
            cwd: f.cwd,
            threadId,
            runId: 'id',
            prompt: 'secret',
            model: 'beta',
            reasoningEffort: 'high',
            sandbox: 'read-only',
            images: ['a.png'],
          }),
        );
        expect(events.map((e) => e.type)).toEqual(['system', 'text', 'done']);
        const log = await f.requests();
        expect(log[0]).toMatchObject({
          argv: ['app-server'],
          home: expect.stringContaining('codex-home'),
          profile: 'work',
        });
        expect(log[3]).toMatchObject({
          method: threadId ? 'thread/resume' : 'thread/start',
          params: { sandbox: 'read-only', developerInstructions: expect.stringContaining('ou_bridge') },
        });
        expect(log[4]).toMatchObject({
          method: 'turn/start',
          params: { model: 'beta', effort: 'high', input: [{ text: 'secret' }, { path: 'a.png' }] },
        });
      } finally {
        await adapter.dispose();
      }
    },
  );
  it.each(['exit', 'fail', 'hang'])('handles %s', async (mode) => {
    const f = await fixture(mode);
    const adapter = new CodexAdapter({ ...f, profileStateDir: f.cwd });
    try {
      const run = adapter.run({ cwd: f.cwd, prompt: 'test', runId: 'r' });
      const events = [];
      for await (const e of run.events) {
        events.push(e);
        if (e.type === 'text' && mode === 'hang') await run.stop();
      }
      expect(events.at(-1)?.type).toBe(mode === 'hang' ? 'done' : 'error');
      if (mode === 'hang') expect(events.at(-1)).toMatchObject({ terminationReason: 'interrupted' });
    } finally {
      await adapter.dispose();
    }
  });
});
