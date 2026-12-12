import { expect, it, vi } from 'vitest';

import { discoverCodexModels } from '@/agent/codex/models';

it.each([
  [undefined, ['fast']],
  ['beta', ['priority']],
  ['unknown', []],
] as const)(
  'uses only the service tiers for %s even when quota is unavailable',
  async (candidate, tiers) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            model: 'alpha',
            isDefault: true,
            serviceTiers: [{ id: 'default' }, { id: 'fast' }],
            inputModalities: ['text', 'image'],
          },
        ],
        nextCursor: 'page2',
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: 'beta',
            additionalSpeedTiers: ['default', 'priority'],
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
          },
        ],
      })
      .mockRejectedValueOnce(Error('quota unavailable'));

    const data = await discoverCodexModels({ call }, candidate);
    expect(call).toHaveBeenNthCalledWith(2, 'model/list', { cursor: 'page2', includeHidden: false });
    expect(data.options.flatMap((o) => o.values)).toEqual(tiers);
    expect(data.models[1]).toMatchObject({
      id: 'beta',
      name: 'beta',
      reasoningEfforts: ['high'],
      defaultReasoningEffort: 'high',
    });
    expect(data.imageInput).toBe(true);
    expect(data.accountQuota).toBeUndefined();
  },
);
