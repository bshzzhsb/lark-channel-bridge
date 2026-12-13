import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { restartUi, runUi, serveUi, startUi, stopUi } from '@/cli/commands/ui';
import { registerUi } from '@/cli/ui-commands';

vi.mock('@/cli/commands/ui', () => ({
  restartUi: vi.fn(), runUi: vi.fn(), serveUi: vi.fn(), startUi: vi.fn(), stopUi: vi.fn(),
}));

describe('console commands', () => {
  it.each([
    ['ui start', startUi, {}],
    ['ui serve --inherit-token', serveUi, { inheritToken: true }],
    ['ui restart', restartUi, {}],
    ['ui restart --rotate-token', restartUi, { rotateToken: true }],
    ['ui stop', stopUi, {}],
    ['ui open', runUi, {}],
    ['ui url', runUi, { print: true }],
    ['ui', runUi, {}],
    ['ui --print', runUi, { print: true }],
    ['web-ui', startUi, {}],
    ['web-ui stop', stopUi, {}],
  ] as const)('routes %s', async (args, action, options) => {
    vi.clearAllMocks();
    const cli = new Command();
    registerUi(cli);
    await cli.parseAsync(args.split(' '), { from: 'user' });
    expect(action).toHaveBeenCalledOnce();
    expect(vi.mocked(action).mock.calls[0]?.[0]).toEqual(options);
  });
});
