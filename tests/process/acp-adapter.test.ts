import { afterEach, describe, expect, it, vi } from 'vitest';

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AcpAdapter } from '@/agent/acp/adapter';
import { detectInstalledAgents } from '@/agent/detection';
import { type AcpAgentKind, localAgents } from '@/config/agent-kinds';
import { agentKindFromString, loadRootConfig } from '@/config/profile/store';
import { createRuntimeAgent } from '@/runtime/agent-runtime';
import { onboardState, writeNewProfile } from '@/ui/onboard';

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe.each(['doubao', 'agy'] as const)('%s bridge adapter', (kind) => {
  it('detects custom paths and persists Web-created profiles for the shared runtime', async () => {
    const f = await fakeCli(kind);
    vi.stubEnv(localAgents[kind].binaryEnv, f.binary);

    expect(agentKindFromString(`${kind}-cli`)).toBe(kind);
    expect(await detectInstalledAgents()).toContainEqual({ kind, binaryPath: f.binary });
    expect((await onboardState(f.root)).detectedAgents).toContain(kind);
    await writeNewProfile(
      {
        profile: 'work',
        agentKind: kind,
        appId: 'cli_work',
        appSecret: 'secret',
        tenant: 'feishu',
        workspace: f.root,
      },
      f.root,
    );
    const stored = await loadRootConfig(join(f.root, 'config.json'));
    const profile = stored?.profiles.work;
    expect(profile).toMatchObject({ agentKind: kind, [kind]: { binaryPath: f.binary } });
    if (!profile) throw new Error('expected saved profile');
    const adapter = createRuntimeAgent(profile, { profileDir: f.root });
    expect(adapter).toBeInstanceOf(AcpAdapter);
    expect(adapter.id).toBe(kind);
    expect(await adapter.checkAvailability?.()).toMatchObject({ ok: true });
  });

  it('detects missing ACP capabilities and rejects restricted access before spawn', async () => {
    const f = await fakeCli(kind, { help: 'Legacy CLI' });
    const adapter = new AcpAdapter(kind, { binary: f.binary });
    expect(await adapter.checkAvailability()).toMatchObject({
      ok: false,
      diagnostic: { agentId: kind, code: 'agent-capability-unsupported' },
    });
    expect(() =>
      adapter.run({ runId: 'restricted', cwd: f.root, prompt: 'hello', sandbox: 'read-only' }),
    ).toThrow(/full access/);
    await expect(readFile(f.recordPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
async function fakeCli(kind: AcpAgentKind, options: { help?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'bridge-acp-proc-'));
  roots.push(root);
  const script = join(root, `${kind}.cjs`);
  const binary = process.platform === 'win32' ? join(root, `${kind}.CMD`) : script;
  const recordPath = join(root, 'run.json');
  await writeFile(
    script,
    `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('1.0.0');
else if (args[0] === '--help') console.log(${JSON.stringify(options.help ?? 'acp serve')});
else require('node:fs').writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify(args));
`,
    { mode: 0o755 },
  );
  if (process.platform === 'win32')
    await writeFile(binary, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  return { root, binary, recordPath };
}
