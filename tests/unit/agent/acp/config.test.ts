import { expect, it, vi } from 'vitest';

import { describeCapabilities, findConfigOption, setConfigOption } from '@/agent/acp/config';

it('uses the server option ID and refreshes available effort levels after a model switch', async () => {
  const state = { configOptions: [{ id: 'model_id', category: 'model', currentValue: 'a' }] };
  const call = vi.fn().mockResolvedValue({
    configOptions: [
      { id: 'model_id', category: 'model', currentValue: 'b' },
      { id: 'reasoning_effort', category: 'thought_level', currentValue: 'high' },
    ],
  });
  const session = { kind: 'trae' as const, id: 'one', state, rpc: { call } };

  await setConfigOption(session, 'model', 'b');
  await setConfigOption(session, 'thought_level', 'high');

  expect(call).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledWith('session/set_config_option', {
    sessionId: 'one',
    configId: 'model_id',
    value: 'b',
  });
  expect(findConfigOption(state, 'thought_level')?.currentValue).toBe('high');
});

it('converts boolean choices and rejects an unconfirmed change', async () => {
  const state = { configOptions: [{ id: 'speed', type: 'boolean', currentValue: false }] };
  const call = vi.fn().mockResolvedValue({});
  expect(describeCapabilities([], { state, caps: {} }).options[0]?.values).toEqual(['true', 'false']);
  await expect(
    setConfigOption({ id: 'one', kind: 'agy', rpc: { call }, state }, 'speed', 'true'),
  ).rejects.toThrow('未接受配置');
  expect(call).toHaveBeenCalledWith(
    'session/set_config_option',
    expect.objectContaining({ value: true }),
  );
});

it('supports legacy model selection without accepting unrelated options', async () => {
  const call = vi.fn().mockResolvedValue({});
  const session = {
    kind: 'agy' as const,
    id: 'one',
    state: { models: { currentModelId: 'a' } },
    rpc: { call },
  };
  await setConfigOption(session, 'model', 'b');
  expect(call).toHaveBeenCalledWith('session/set_model', { sessionId: 'one', modelId: 'b' });
  expect(session.state.models.currentModelId).toBe('b');
  await expect(setConfigOption(session, 'thought_level', 'low')).rejects.toThrow('不支持配置');
});
