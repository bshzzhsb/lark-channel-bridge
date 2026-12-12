import { afterEach, describe, expect, it, vi } from 'vitest';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpAdapter } from '@/agent/acp/adapter';
import { checkAcpAvailability } from '@/agent/acp/preflight';
import { capabilityForProfile, usesThreadSessions } from '@/agent/capability';
import { detectInstalledAgents } from '@/agent/detection';
import { createDefaultProfileConfig } from '@/config/profile/schema';
import { createRootConfig, loadRootConfig, saveRootConfig } from '@/config/profile/store';
import { createRuntimeAgent } from '@/runtime/agent-runtime';
import { createBootstrapAcpConfig } from '@/runtime/profile/factory';

import { writeVersionExecutable } from '../../helpers/fake-executable';
import { writeFakeTrae } from '../../helpers/fake-trae';

const roots: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'trae-unit-'));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('TRAE configuration and capabilities', () => {
  it('only discovers traecli and never probes the other executable name', async () => {
    const dir = await root();
    vi.stubEnv('PATH', dir);
    vi.stubEnv('LARK_CHANNEL_CLAUDE_BIN', join(dir, 'missing-claude'));
    vi.stubEnv('LARK_CHANNEL_CODEX_BIN', join(dir, 'missing-codex'));
    vi.stubEnv('LARK_CHANNEL_TRAE_BIN', 'traecli');
    await writeVersionExecutable(dir, 'traex', 'traecli 0.212.1');
    expect(await detectInstalledAgents()).toEqual([]);
    const path = await writeVersionExecutable(dir, 'traecli', 'traecli 0.212.1');
    expect(await detectInstalledAgents()).toEqual([{ kind: 'trae', binaryPath: path }]);
  });

  it('honors explicit paths before the environment and never falls back from invalid explicit paths', async () => {
    const dir = await root();
    const fake = await writeFakeTrae(dir);
    vi.stubEnv('LARK_CHANNEL_TRAE_BIN', join(dir, 'missing'));
    expect(await createBootstrapAcpConfig('trae', fake.binary)).toEqual({ binaryPath: fake.binary });
    vi.stubEnv('LARK_CHANNEL_TRAE_BIN', fake.binary);
    expect(await createBootstrapAcpConfig('trae')).toEqual({ binaryPath: fake.binary });
    await expect(createBootstrapAcpConfig('trae', join(dir, 'missing'))).rejects.toMatchObject({
      diagnostic: { agentId: 'trae', code: 'agent-binary-not-found' },
    });
  });

  it.each([{ version: 'coco 1.0.0' }, { unsupportedExec: true }])(
    'rejects a legacy or incompatible CLI: %j',
    async (options) => {
      const fake = await writeFakeTrae(await root(), options);
      expect(await checkAcpAvailability('trae', fake.binary)).toMatchObject({
        ok: false,
        diagnostic: { agentId: 'trae', code: 'agent-capability-unsupported' },
      });
    },
  );

  it('round-trips TRAE configuration and constructs an independent runtime adapter', async () => {
    const dir = await root();
    const profile = createDefaultProfileConfig({
      agentKind: 'trae',
      trae: { binaryPath: '/usr/local/bin/traecli' },
      accounts: { app: { id: 'cli_test', secret: '${APP_SECRET}', tenant: 'feishu' } },
    });
    await saveRootConfig(createRootConfig('trae', profile), join(dir, 'config.json'));
    const loaded = (await loadRootConfig(join(dir, 'config.json')))!.profiles.trae!;
    expect(loaded.trae).toEqual(profile.trae);
    expect(loaded.codex).toBeUndefined();
    expect(capabilityForProfile(loaded)).toMatchObject({ agentId: 'trae', sessionKind: 'trae-thread' });
    expect(usesThreadSessions('trae')).toBe(true);
    const adapter = createRuntimeAgent(loaded, { profileDir: dir });
    expect(adapter).toBeInstanceOf(AcpAdapter);
    expect(adapter.id).toBe('trae');
  });
});
