import { registerApp } from '@larksuite/channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {ClaudeAdapter} from '@/agent/claude/adapter';
import type { Controls } from '@/commands';
import { resolveAppPaths } from '@/config/app-paths';
import { createDefaultProfileConfig } from '@/config/profile/schema';
import {
  createRootConfig,
  loadRootConfig,
  runtimeProfileConfig,
  saveRootConfig,
  writeActiveProfile,
} from '@/config/profile/store';
import { logFileName } from '@/core/logger/files';
import { formatLocalDateKey, formatLocalTimestamp } from '@/core/logger/format';
import { getServiceAdapter, matchesProfileService } from '@/daemon/service-adapter';
import { withProfileAndAppLocks } from '@/runtime/locks';
import { isAlive, register, unregister, updateEntry } from '@/runtime/registry';
import { ProfileProcesses } from '@/ui/profile/processes';
import { startProfileServer } from '@/ui/profile/server';
import { startUiServer } from '@/ui/server';
import { readUiSidecar } from '@/ui/sidecar';
import type { UiServerHandle } from '@/ui/types';
import { validateAppCredentials } from '@/utils/feishu-auth';

vi.mock('@larksuite/channel', async (importOriginal) => ({
  ...await importOriginal<typeof import('@larksuite/channel')>(),
  registerApp: vi.fn(),
}));
vi.mock('@/utils/feishu-auth', () => ({ validateAppCredentials: vi.fn() }));

vi.mock('@/daemon/service-adapter', () => ({
  getServiceAdapter: vi.fn(),
  matchesProfileService: vi.fn(),
}));
vi.mock('@/daemon/prepare-profile', () => ({ prepareProfileService: vi.fn() }));
vi.mock('@/runtime/registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/runtime/registry')>(),
  isAlive: vi.fn(() => true),
}));

const app = { id: 'cli_test', secret: '${APP_SECRET}', tenant: 'feishu' as const };

const roots: string[] = [];
let handle: UiServerHandle;
let rootDir: string;
let configPath: string;
let base: string;
let online: Map<string, Controls>;
let workers: Map<string, { stop(): Promise<void>; server: UiServerHandle }>;

async function startWorker(profile: string) {
  const paths = resolveAppPaths({ rootDir, profile });
  const root = (await loadRootConfig(configPath))!;
  const cfg = runtimeProfileConfig(root, profile);
  const profileConfig = root.profiles[profile]!;
  const appId = cfg.accounts.app.id;
  let started!: (server: UiServerHandle) => void;
  let stop!: () => void;
  const ready = new Promise<UiServerHandle>((resolve) => { started = resolve; });
  const running = new Promise<void>((resolve) => { stop = resolve; });
  const task = withProfileAndAppLocks(paths, appId, profileConfig.agentKind, async () => {
    const entry = await register({
      appId,
      tenant: cfg.accounts.app.tenant,
      profileName: profile,
      agentKind: profileConfig.agentKind,
      configPath,
      version: 'worker',
      registryFile: paths.userRegistryFile,
    });
    const controls = {
      configPath, profile, cfg, profileConfig,
      ownerRefreshState: 'unknown', processId: entry.id,
      refreshOwner: async () => {}, restart: async () => {}, exit: async () => {},
    } satisfies Controls;
    online.set(profile, controls);
    await updateEntry(entry.id, { botName: `bot-${profile}` }, paths.userRegistryFile);
    const server = await startProfileServer(paths, controls, () => online.get(profile), () => undefined, stop);
    started(server);
    await running;
    await server.close();
    online.delete(profile);
    await unregister(entry.id, paths.userRegistryFile);
  });
  const server = await Promise.race([ready, task.then(() => { throw new Error('worker exited before starting'); })]);
  workers.set(profile, { server, stop: () => { stop(); return task; } });
}

function get(path: string, token?: string, headers: Record<string, string> = {}) {
  return fetch(`${base}${path}`, { headers: { ...(token ? { 'x-ui-token': token } : {}), ...headers } });
}
function post(path: string, token: string, body: unknown) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'x-ui-token': token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(res: Response): Promise<any> {
  return res.json();
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'bridge-ui-'));
  roots.push(rootDir);
  configPath = join(rootDir, 'config.json');
  await mkdir(join(rootDir, 'profiles', 'claude'), { recursive: true });
  await saveRootConfig(
    createRootConfig('claude', createDefaultProfileConfig({ agentKind: 'claude', accounts: { app } })),
    configPath,
  );
  // second profile 'work' on disk (offline)
  const rc = (await loadRootConfig(configPath))!;
  await mkdir(join(rootDir, 'profiles', 'work'), { recursive: true });
  rc.profiles.work = createDefaultProfileConfig({ agentKind: 'claude', accounts: { app: { ...app, id: 'cli_work' } } });
  await saveRootConfig(rc, configPath);
  await writeActiveProfile(rootDir, 'claude');

  vi.resetAllMocks();
  vi.mocked(isAlive).mockReturnValue(true);
  online = new Map();
  workers = new Map();
  await startWorker('claude');

  handle = await startUiServer({ version: 'test', rootDir, processes: new ProfileProcesses(rootDir, 500) });
  base = `http://127.0.0.1:${handle.port}`;
});

afterEach(async () => {
  await handle?.close();
  await Promise.all([...workers.values()].map(({ stop }) => stop()));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

function stubService(installed: boolean, running = false) {
  const ok = () => ({ ok: true, stderr: '' });
  const adapter = {
    platformName: 'Test service manager',
    fileExists: vi.fn(() => installed),
    isRunning: vi.fn(() => running),
    servicePath: () => 'test-service',
    install: vi.fn(async () => {}),
    start: vi.fn<() => ReturnType<typeof ok> | Promise<ReturnType<typeof ok>>>(ok),
    stop: vi.fn(ok),
    stopAndDisableAutostart: vi.fn<() => ReturnType<typeof ok> | Promise<ReturnType<typeof ok>>>(ok),
    disableAutostart: vi.fn(ok),
    restart: vi.fn<() => ReturnType<typeof ok> | Promise<ReturnType<typeof ok>>>(ok),
    waitUntilStopped: vi.fn(async () => true),
    deleteFile: vi.fn(async () => {}),
    describeStatus: () => '',
    parseStatus: () => ({ pid: String(process.pid) }),
  };
  vi.mocked(getServiceAdapter).mockReturnValue(adapter);
  vi.mocked(matchesProfileService).mockResolvedValue(true);
  return adapter;
}

describe('console execution and startup settings', () => {
  it.each(['claude', 'work'])('persists execution settings on %s and rejects invalid changes atomically', async (profile) => {
    const url = '/api/config?profile=' + profile;
    const permissions = { defaultAccess: 'workspace', maxAccess: 'workspace' };
    const patch = { workspace: rootDir, permissions, agentStopGraceMs: 700,
      attachments: { maxCount: 3, cacheTtlMs: 12345 }, meeting: { pollIntervalMs: 4100 } };
    const saved = await post(url, handle.token, patch);
    expect(saved.status).toBe(200);
    expect(await json(saved)).toMatchObject({ ...patch, workspace: expect.any(String) });
    const root = (await loadRootConfig(configPath))!;
    expect(root.migrations?.permissionDefaultsV1).toContain(profile);
    expect(root.profiles[profile]).toMatchObject({ permissions, preferences: { agentStopGraceMs: 700 },
      attachments: { maxCount: 3, maxBytes: 104857600 }, sandbox: { maxMode: 'workspace-write' } });
    if (profile === 'claude') expect(online.get(profile)?.profileConfig.permissions).toEqual(permissions);
    for (const invalid of [{ workspace: '/' }, { agentStopGraceMs: 0 }, { attachments: { maxCount: -1 } },
      { permissions: { ...permissions, defaultAccess: 'full' } }]) {
      expect((await post(url, handle.token, { ...invalid, mode: 'team' })).status).toBe(400);
    }
    expect(await loadRootConfig(configPath)).toEqual(root);
  });

  it('protects startup secrets, rejects online and stale changes, and switches agents offline', async () => {
    const path = '/api/profiles/startup?profile=';
    expect((await post(path + 'claude', handle.token, {})).status).toBe(409);
    const url = path + 'work';
    const initial = await json(await get(url, handle.token));
    expect(JSON.stringify(initial)).not.toContain('APP_SECRET');
    const patch = { ...initial, agentKind: 'codex', binaries: { codex: process.execPath },
      appSecret: '', inheritCodexHome: false, ignoreUserConfig: true, codexHome: rootDir,
      globalSecrets: { providers: { custom: { source: 'exec', command: 'private-command',
        args: ['private-arg'], env: { KEY: 'private-value' } } }, defaults: { exec: 'custom' } } };
    expect((await post(url, handle.token, patch)).status).toBe(200);
    expect((await post(url, handle.token, patch)).status).toBe(409);
    const next = await json(await get(url, handle.token));
    expect(JSON.stringify(next)).not.toContain('private-');
    expect(next).toMatchObject({ agentKind: 'codex', inheritCodexHome: false, codexHome: rootDir });
    next.globalSecrets.providers.custom.maxOutputBytes = 1024;
    expect((await post(url, handle.token, { ...next, appSecret: '' })).status).toBe(200);
    const root = (await loadRootConfig(configPath))!;
    expect(root.secrets?.providers?.custom).toEqual({ ...patch.globalSecrets.providers.custom, maxOutputBytes: 1024 });
    expect(root.profiles.work?.accounts.app.secret).toBe(app.secret);
  });

  it('validates replacement credentials and stores only a reference', async () => {
    const url = '/api/profiles/startup?profile=work';
    const initial = await json(await get(url, handle.token));
    const body = { ...initial, tenant: 'lark', appId: 'cli_new', appSecret: 'not-for-display' };
    vi.mocked(validateAppCredentials).mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    expect((await post(url, handle.token, body)).status).toBe(400);
    expect((await post(url, handle.token, body)).status).toBe(200);
    expect(await readFile(configPath, 'utf8')).not.toContain(body.appSecret);
    const next = await json(await get(url, handle.token));
    expect(next).toMatchObject({ appId: 'cli_new', tenant: 'lark', reference: { source: 'exec', provider: 'bridge' } });
    expect(JSON.stringify(next)).not.toContain(body.appSecret);
  });
});

describe('standalone UI server / discovery and request checks', () => {
  it('keeps the old URL valid across a console restart until token rotation', async () => {
    const { token, url, port } = handle;
    await handle.close();
    handle = await startUiServer({
      version: 'test', rootDir, port,
      consoleLifecycle: { instance: 'replacement', inheritedToken: token, stop: () => {} },
    });
    expect(handle.url).toBe(url);
    expect((await get('/api/status', token)).status).toBe(200);
    await handle.close();
    handle = await startUiServer({ version: 'test', rootDir, port });
    expect((await get('/api/status', token)).status).toBe(401);
    expect((await get('/api/status', handle.token)).status).toBe(200);
  });

  it('reads redacted per-profile logs and statistics locally even when the bot is offline', async () => {
    const { logsDir } = resolveAppPaths({ profile: 'work', rootDir });
    const now = new Date();
    await mkdir(logsDir, { recursive: true });
    const event = {
      ts: formatLocalTimestamp(now), phase: 'card', event: 'final', terminal: 'done',
      level: 'info', durationMs: 125, token: 'sensitive', traceId: 'trace-1',
    };
    await writeFile(join(logsDir, logFileName(formatLocalDateKey(now))), JSON.stringify(event) + '\n');
    for (const endpoint of ['logs', 'stats']) {
      expect((await get('/api/' + endpoint + '?profile=work')).status).toBe(401);
      expect((await get('/api/' + endpoint + '?profile=unknown', handle.token)).status).toBe(404);
    }
    const logs = await json(await get('/api/logs?profile=work', handle.token));
    expect(logs.entries).toMatchObject([{ token: '[REDACTED]', traceId: 'trace-1' }]);
    expect(await json(await get('/api/stats?profile=work', handle.token))).toMatchObject({ done: 1, avgMs: 125 });
    expect(await json(await get('/api/stats?profile=claude', handle.token))).toMatchObject({ runs: 0 });
    expect((await get('/api/stats?profile=work&period=invalid', handle.token)).status).toBe(400);
  });

  it('forwards discovery parameters and validates live model settings before persistence', async () => {
    const state = online.get('claude')!;
    state.profileConfig.workspaces.default = rootDir;
    const spy = vi.spyOn(ClaudeAdapter.prototype, 'discover').mockResolvedValue({
      protocol: 'claude-sdk',
      models: [{ id: 'beta', name: 'Beta', reasoningEfforts: ['high'] }],
      options: [],
      imageInput: true,
      sessionList: true,
      sessionResume: true,
      sessionFork: true,
    });
    try {
      for (const route of ['capabilities', 'models', 'options']) {
        const res = await get(
          '/api/agent/' + route + '?profile=claude&model=beta&refresh=1',
          handle.token,
        );
        expect(await json(res)).toMatchObject({ protocol: 'claude-sdk', reasoningEffort: true });
      }
      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy).toHaveBeenCalledWith(rootDir, 'beta');
      const save = (effort: string) =>
        post('/api/config', handle.token, { model: 'beta', reasoningEffort: effort });
      expect((await save('bogus')).status).toBe(400);
      expect((await save('high')).status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(3);
      expect((await loadRootConfig(configPath))!.profiles.claude?.preferences.reasoningEffort).toBe(
        'high',
      );
      expect((await post('/api/config', handle.token, { model: 'custom' })).status).toBe(200);
      expect(state.profileConfig.preferences.reasoningEffort).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects API calls without the token', async () => {
    expect((await get('/api/status')).status).toBe(401);
    expect((await get('/api/config', 'wrong-token-value')).status).toBe(401);
  });

  it('rejects cross-origin requests', async () => {
    const res = await get('/api/status', handle.token, { origin: 'http://evil.example.com' });
    expect(res.status).toBe(403);
  });

  it.each([undefined, 'unknown-agent', 42])('rejects invalid agentKind %s when creating a profile', async (agentKind) => {
    const res = await post('/api/profiles', handle.token, { profile: 'new-profile', agentKind });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ error: expect.stringContaining('agentKind') });
    expect((await loadRootConfig(configPath))?.profiles).not.toHaveProperty('new-profile');
  });

  it('serves the console shell without a token', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('控制台');
  });
});

describe('standalone UI server / profile settings and access', () => {
  it('returns status and config for the active (online) profile', async () => {
    const status = await json(await get('/api/status', handle.token));
    expect(status).toMatchObject({ hosted: true, version: 'test', activeProfile: 'claude', online: 1 });

    const config = await json(await get('/api/config', handle.token));
    expect(config.mode).toBe('personal');
    expect(config.dmReplyPlacement).toBe('conversation');
    expect(config.groupReplyPlacement).toBe('thread');
    expect(config.live).toBe(true);
  });

  it('applies a config change live to an online profile and persists it', async () => {
    const view = await json(
      await post('/api/config', handle.token, {
        mode: 'team', maxConcurrentRuns: 7, requireMentionInGroup: false,
        dmReplyPlacement: 'thread', groupReplyPlacement: 'conversation',
      }),
    );
    expect(view.mode).toBe('team');
    expect(view.live).toBe(true);
    expect(view.dmReplyPlacement).toBe('thread');
    expect(view.groupReplyPlacement).toBe('conversation');
    expect(online.get('claude')?.profileConfig.mode).toBe('team'); // in-memory controls updated

    const saved = JSON.parse(await readFile(configPath, 'utf8'));
    expect(saved.profiles.claude.mode).toBe('team');
    expect(saved.profiles.claude.preferences).toMatchObject({
      dmReplyPlacement: 'thread', groupReplyPlacement: 'conversation',
    });
  });

  it('reads and writes an offline profile on disk (deferred, live=false)', async () => {
    const view = await json(await get('/api/config?profile=work', handle.token));
    expect(view.live).toBe(false);

    const saved = await json(
      await post('/api/config?profile=work', handle.token, { mode: 'team' }),
    );
    expect(saved.live).toBe(false);
    const disk = JSON.parse(await readFile(configPath, 'utf8'));
    expect(disk.profiles.work.mode).toBe('team');
    expect(disk.profiles.claude.mode).toBe('personal');
  });

  it('adds and removes access entries', async () => {
    const added = await json(await post('/api/access', handle.token, { action: 'add', kind: 'user', id: 'ou_alice' }));
    expect(added.allowedUsers).toContain('ou_alice');
    const removed = await json(await post('/api/access', handle.token, { action: 'remove', kind: 'user', id: 'ou_alice' }));
    expect(removed.allowedUsers).not.toContain('ou_alice');
  });

  it('sets and clears a per-chat @-mention override, and drops it when the chat is removed', async () => {
    await json(await post('/api/access', handle.token, { action: 'add', kind: 'chat', id: 'oc_grp' }));

    // Set an override (respond to all — no @ needed).
    const set = await json(
      await post('/api/access', handle.token, { action: 'set-mention', kind: 'chat', id: 'oc_grp', requireMention: false }),
    );
    expect(set.chatRequireMention).toEqual({ oc_grp: false });
    expect(online.get('claude')?.profileConfig.access.chatRequireMention).toEqual({ oc_grp: false });

    // Clear it (follow global) with null.
    const cleared = await json(
      await post('/api/access', handle.token, { action: 'set-mention', kind: 'chat', id: 'oc_grp', requireMention: null }),
    );
    expect(cleared.chatRequireMention).toEqual({});

    // Re-set then remove the chat → override is dropped too.
    await json(await post('/api/access', handle.token, { action: 'set-mention', kind: 'chat', id: 'oc_grp', requireMention: true }));
    const afterRemove = await json(
      await post('/api/access', handle.token, { action: 'remove', kind: 'chat', id: 'oc_grp' }),
    );
    expect(afterRemove.allowedChats).not.toContain('oc_grp');
    expect(afterRemove.chatRequireMention).toEqual({});
  });
});

describe('standalone UI server / runtime operations', () => {
  it('lists profiles with online flag from the process registry', async () => {
    const { profiles } = await json(await get('/api/profiles', handle.token));
    const byName = Object.fromEntries(profiles.map((p: { name: string }) => [p.name, p]));
    expect(byName.claude.running).toBe(true);
    expect(byName.work.running).toBe(false);
  });

  it('lists online channels from the process registry', async () => {
    const { bots } = await json(await get('/api/bots', handle.token));
    expect(bots.map((b: { profileName: string }) => b.profileName)).toEqual(['claude']);
  });

  it.each([false, true])('starts an OS service and installs it only if needed (registered=%s)', async (installed) => {
    const adapter = stubService(installed);
    vi.mocked(adapter.start).mockImplementation(async () => {
      await startWorker('work');
      return { ok: true, stderr: '' };
    });
    expect((await post('/api/profiles/start', handle.token, { profile: 'work' })).status).toBe(200);
    expect(adapter.install).toHaveBeenCalledTimes(installed ? 0 : 1);
    expect(adapter.start).toHaveBeenCalledOnce();
    expect(await json(await get('/api/status', handle.token))).toMatchObject({ online: 2 });
  });

  it('stops an owned service through its adapter and disables autostart', async () => {
    const adapter = stubService(true, true);
    vi.mocked(adapter.stopAndDisableAutostart).mockImplementation(async () => {
      await workers.get('claude')!.stop();
      vi.mocked(isAlive).mockReturnValue(false);
      return { ok: true, stderr: '' };
    });
    expect((await post('/api/profiles/stop', handle.token, { profile: 'claude' })).status).toBe(200);
    expect(adapter.stopAndDisableAutostart).toHaveBeenCalledOnce();
    expect(online.has('claude')).toBe(false);
  });

  it('stops a foreground worker without affecting another profile', async () => {
    await startWorker('work');
    // The fixture hosts both workers inside the test process.
    vi.mocked(isAlive).mockReturnValue(false);
    expect((await post('/api/profiles/stop', handle.token, { profile: 'claude' })).status).toBe(200);
    expect(online.has('claude')).toBe(false);
    expect(online.has('work')).toBe(true);
    expect(await json(await get('/api/status', handle.token))).toMatchObject({ online: 1 });
  });

  it('leaves a same-name service in another config root untouched', async () => {
    const adapter = stubService(true);
    vi.mocked(matchesProfileService).mockResolvedValue(false);
    expect((await post('/api/profiles/start', handle.token, { profile: 'work' })).status).toBe(409);
    expect(adapter.install).not.toHaveBeenCalled();
    expect(adapter.start).not.toHaveBeenCalled();
  });

  it('requires authorization for bulk restart and returns each profile result', async () => {
    const inactive = stubService(true);
    const running = stubService(true, true);
    vi.mocked(getServiceAdapter).mockImplementation((profile) => profile === 'claude' ? inactive : running);
    running.restart.mockReturnValue({ ok: false, stderr: 'restart rejected' });

    expect((await post('/api/profiles/restart-all', 'invalid', {})).status).toBe(401);
    expect(running.restart).not.toHaveBeenCalled();

    const response = await post('/api/profiles/restart-all', handle.token, {});
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ results: [
      { profile: 'claude', status: 'skipped', message: '没有运行中的后台服务' },
      { profile: 'work', status: 'failed', message: 'restart rejected' },
    ] });
    expect(inactive.restart).not.toHaveBeenCalled();
    expect(running.restart).toHaveBeenCalledOnce();
  });

  it('restarts a single running service in place without disabling autostart', async () => {
    expect((await post('/api/profiles/restart', 'invalid', { profile: 'claude' })).status).toBe(401);
    expect((await post('/api/profiles/restart', handle.token, { profile: 'work' })).status).toBe(409);

    const adapter = stubService(true, true);
    const previousId = online.get('claude')?.processId;
    vi.mocked(adapter.restart).mockImplementation(async () => {
      await workers.get('claude')!.stop();
      await startWorker('claude');
      return { ok: true, stderr: '' };
    });

    const response = await post('/api/profiles/restart', handle.token, { profile: 'claude' });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ ok: true, profile: 'claude' });
    expect(adapter.restart).toHaveBeenCalledOnce();
    expect(adapter.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(online.get('claude')?.processId).toBeTruthy();
    expect(online.get('claude')?.processId).not.toBe(previousId);
  });

  it('stops a foreground worker and starts its background service on single-profile restart', async () => {
    const adapter = stubService(false, false);
    const previousId = online.get('claude')?.processId;
    vi.mocked(isAlive).mockReturnValue(false);
    vi.mocked(adapter.start).mockImplementation(async () => {
      await startWorker('claude');
      return { ok: true, stderr: '' };
    });

    const response = await post('/api/profiles/restart', handle.token, { profile: 'claude' });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ ok: true, profile: 'claude' });
    expect(adapter.install).toHaveBeenCalledOnce();
    expect(adapter.start).toHaveBeenCalledOnce();
    expect(online.get('claude')?.processId).toBeTruthy();
    expect(online.get('claude')?.processId).not.toBe(previousId);
  });

  it('reports service errors without claiming the profile is online', async () => {
    const adapter = stubService(false);
    vi.mocked(adapter.start).mockReturnValue({ ok: false, stderr: 'service failed' });
    const response = await post('/api/profiles/start', handle.token, { profile: 'work' });
    expect(response.status).toBe(502);
    expect(await json(response)).toEqual({ error: 'service failed' });
    expect(online.has('work')).toBe(false);
  });

  it('keeps an online profile visible when its management endpoint disappears', async () => {
    await rm(resolveAppPaths({ rootDir, profile: 'claude' }).uiFile);
    expect(await json(await get('/api/status', handle.token))).toMatchObject({ online: 1 });
    const response = await post('/api/config?profile=claude', handle.token, { maxConcurrentRuns: 17 });
    expect(response.status).toBe(503);
    expect((await loadRootConfig(configPath))?.profiles.claude?.preferences.maxConcurrentRuns).not.toBe(17);
  });

  it('rejects another profile or instance at the private endpoint', async () => {
    const sidecar = (await readUiSidecar(resolveAppPaths({ rootDir, profile: 'claude' }).uiFile))!;
    const target = `http://127.0.0.1:${sidecar.port}/api/config`;
    const headers = { 'x-ui-token': sidecar.token, 'x-ui-instance': sidecar.instance };
    expect((await fetch(`${target}?profile=work`, { headers })).status).toBe(404);
    expect((await fetch(`${target}?profile=claude`, {
      headers: { ...headers, 'x-ui-instance': 'stale' },
    })).status).toBe(409);
  });

  it('returns 404 for an unknown QR registration session', async () => {
    const res = await get('/api/profiles/qr/status?sessionId=nope', handle.token);
    expect(res.status).toBe(404);
  });

  it('requires a valid agentKind before completing a scanned QR registration', async () => {
    vi.mocked(registerApp).mockImplementationOnce(async ({ onQRCodeReady }) => {
      onQRCodeReady({ url: 'https://example.com/qr', expireIn: 60 });
      return { client_id: 'cli_qr', client_secret: 'test-secret' };
    });
    vi.mocked(validateAppCredentials).mockResolvedValueOnce({ ok: true, botName: 'qr-bot' });
    const start = await post('/api/profiles/qr/start', handle.token, {});
    expect(start.status).toBe(200);
    const { sessionId } = await json(start);
    await expect.poll(async () => {
      const res = await get(`/api/profiles/qr/status?sessionId=${sessionId}`, handle.token);
      return (await json(res)).status;
    }).toBe('scanned');

    for (const agentKind of [undefined, 'unknown-agent', 42]) {
      const res = await post('/api/profiles/qr/finish', handle.token, { sessionId, agentKind });
      expect(res.status).toBe(400);
      expect(await json(res)).toMatchObject({ error: expect.stringContaining('agentKind') });
    }
    expect((await loadRootConfig(configPath))?.profiles).not.toHaveProperty('qr-bot');

    const finish = { sessionId, agentKind: 'claude' };
    const res = await post('/api/profiles/qr/finish', handle.token, finish);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ profile: 'qr-bot' });

    const retry = await post('/api/profiles/qr/finish', handle.token, finish);
    expect(retry.status).toBe(200);
    expect(await json(retry)).toEqual({ profile: 'qr-bot' });
  });
  });
