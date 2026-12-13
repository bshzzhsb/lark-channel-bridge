import { expect, it, vi } from 'vitest';

import { AcpAdapter } from '@/agent/acp/adapter';
import { nativePermissionMode, normalizePermissions } from '@/config/permissions';
import { createDefaultProfileConfig } from '@/config/profile/schema';
import { createRuntimeAgent } from '@/runtime/agent-runtime';

import { collect, fixture } from '../../../helpers/protocol-cli';

it.each(['agy', 'doubao'] as const)('validates %s native approval modes', (kind) => {
  const permissions = { [kind]: { permissionMode: 'auto' } };
  expect(normalizePermissions({ permissions }).permissions).toMatchObject(permissions);
  const override = normalizePermissions({ permissions: { [kind]: { permissionMode: 'default' } } });
  expect(nativePermissionMode(override.permissions, kind)).toBe('default');
  expect(() => normalizePermissions({ permissions: { [kind]: { permissionMode: 'yolo' } } }))
    .toThrow(kind + '.permissionMode');
});

it.each(['agy', 'doubao'] as const)('keeps %s remaining approvals manual', async (kind) => {
  const f = await fixture('approval');
  const profile = createDefaultProfileConfig({
    agentKind: kind,
    accounts: { app: { id: 'cli_test', secret: 'test', tenant: 'feishu' } },
    permissions: { defaultAccess: 'full', maxAccess: 'full' },
    [kind]: { binaryPath: f.binary },
  });
  const adapter = createRuntimeAgent(profile, { profileDir: f.cwd });
  const approve = vi.fn(async () => true);
  try {
    const events = await collect(adapter.run({
      cwd: f.cwd, prompt: 'hello', runId: 'auto', sandbox: 'danger-full-access', approve,
    }));
    expect(events.at(-1)?.type).toBe('done');
    const log = await f.requests();
    if (kind === 'doubao')
      expect(log[0].argv).toEqual(['acp', 'serve', '--permission-mode', 'auto']);
    else
      expect(log[3]).toMatchObject({
        method: 'session/set_config_option', params: { configId: 'agent-mode', value: 'auto' },
      });
    expect(approve).toHaveBeenCalledOnce();
    expect(log.at(-1).result.outcome.optionId).toBe('once');
  } finally {
    await adapter.dispose?.();
  }
});

it('stops before prompting when AGY lacks a mode setting', async () => {
  const f = await fixture('legacy');
  const adapter = new AcpAdapter('agy', { ...f, permissionMode: 'auto' });
  try {
    const events = await collect(
      adapter.run({ cwd: f.cwd, prompt: 'hello', runId: 'legacy', sandbox: 'danger-full-access' }),
    );
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('不支持配置 mode'),
    });
    expect((await f.requests()).some((r) => r.method === 'session/prompt')).toBe(false);
  } finally {
    await adapter.dispose?.();
  }
});
