import { expect, it, vi } from 'vitest';

import { discoverModels, parseAcpModels } from '@/agent/acp/models';
import type { AcpSession } from '@/agent/acp/types';

it('assigns the current effort choices only to the active model in a grouped catalog', () => {
  const models = parseAcpModels({
    configOptions: [
      {
        category: 'model',
        currentValue: 'beta',
        options: [{ options: [{ value: 'alpha' }, { value: 'beta' }] }],
      },
      { category: 'thought_level', currentValue: 'low', options: [{ value: 'low' }, { value: 'high' }] },
    ],
  });

  expect(models[0]).not.toHaveProperty('reasoningEfforts');
  expect(models[1]).toMatchObject({
    id: 'beta',
    isDefault: true,
    reasoningEfforts: ['low', 'high'],
    defaultReasoningEffort: 'low',
  });
});

it('uses the legacy catalog only when the model choices are missing', () => {
  const models = { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'ACP' }] };
  expect(parseAcpModels({ models })).toEqual([{ id: 'a', name: 'ACP', isDefault: true }]);
  expect(
    parseAcpModels({
      models,
      configOptions: [{ category: 'model', currentValue: 'b', options: [{ value: 'b' }] }],
    }),
  ).toEqual([{ id: 'b', name: 'b', isDefault: true }]);
});

it('returns an empty list after five seconds and removes temporary listeners', async () => {
  vi.useFakeTimers();
  try {
    const session = { state: {}, rpc: { closed: false } } as AcpSession;
    const result = discoverModels(session, 'beta');

    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toEqual([]);
    expect(session.onConfigUpdate).toBeUndefined();
    expect(session.rpc.onClose).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
