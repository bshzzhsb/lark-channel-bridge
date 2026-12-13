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
    ['ui start --public-origin https://host', startUi, { publicOrigin: 'https://host' }],
    ['ui serve --public-origin https://host', serveUi, { publicOrigin: 'https://host' }],
    ['ui restart', restartUi, {}],
    ['ui restart --rotate-token', restartUi, { rotateToken: true }],
    ['ui restart --public-origin https://host', restartUi, { publicOrigin: 'https://host' }],
    ['ui stop', stopUi, {}],
    ['ui open --network', runUi, { network: true }],
    ['ui url', runUi, { print: true }],
    ['ui url --network', runUi, { print: true, network: true }],
    ['ui', runUi, {}],
    ['ui --network --print', runUi, { network: true, print: true }],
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
