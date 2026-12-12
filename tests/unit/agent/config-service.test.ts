import { expect, it, vi } from 'vitest';

import { discoverAgent, selection, validateSelection } from '@/agent/config-service';
import type { AgentAdapter } from '@/agent/types';
import type { MutableProfileState } from '@/config/config-ops';

const state = {
  profile: 'cache-test',
  cfg: { preferences: {} },
  profileConfig: { agentKind: 'trae', workspaces: { default: '/tmp' } },
} as MutableProfileState;

it('normalizes absent and empty service options identically', () => {
  expect(selection(state, undefined, '', {})).toEqual(selection(state, undefined, undefined, undefined));
});

it('shows stale models with a warning but never validates changed settings against them', async () => {
  vi.useFakeTimers();
  try {
    const data = { models: [{ id: 'beta', reasoningEfforts: ['high'] }], options: [] };
    const discover = vi.fn().mockResolvedValueOnce(data).mockRejectedValue(Error('offline'));
    const agent = { discover } as unknown as AgentAdapter;
    await discoverAgent(state, 'beta', false, agent);
    vi.advanceTimersByTime(3600000);
    const display = discoverAgent(state, 'beta', true, agent);
    const saving = validateSelection(state, { model: 'beta', reasoningEffort: 'high' }, agent);
    await expect(display).resolves.toMatchObject({
      ...data,
      warning: expect.stringContaining('offline'),
    });
    await expect(saving).rejects.toThrow('offline');
    expect(discover).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps default model preferences when a legacy profile saves unrelated settings', async () => {
  const current = {
    ...state,
    cfg: { ...state.cfg, preferences: { model: 'default', reasoningEffort: 'high' } },
  };
  const discover = vi.fn();
  const settings = selection(current, undefined, undefined, undefined);

  expect(settings.reasoningEffort).toBe('high');
  await validateSelection(current, settings, { discover } as unknown as AgentAdapter);
  expect(discover).not.toHaveBeenCalled();
});
