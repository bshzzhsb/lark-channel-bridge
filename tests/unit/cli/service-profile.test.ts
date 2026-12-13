import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServiceAdapter } from '@/daemon/service-adapter';
import type { ProcessEntry } from '@/runtime/registry';
import { ProfileProcesses } from '@/ui/profile/processes';

const mocks = vi.hoisted(() => ({
  restartUi: vi.fn(),
  adapter: undefined as unknown as ServiceAdapter,
  getServiceAdapter: vi.fn(),
  matchesProfileService: vi.fn(),
  setupLarkCli: vi.fn(),
  materializeEnvSecretForService: vi.fn(),
  resolveProfileRuntime: vi.fn(),
  readAndPrune: vi.fn(),
  readLiveEntries: vi.fn(),
  checkRuntimeLock: vi.fn(),
  stopProcessEntry: vi.fn(),
  readActiveProfile: vi.fn(),
  loadRootConfig: vi.fn(),
}));

vi.mock('@/cli/commands/ui', () => ({ restartUi: mocks.restartUi }));

vi.mock('@/daemon/service-adapter', () => ({
  getServiceAdapter: mocks.getServiceAdapter,
  matchesProfileService: mocks.matchesProfileService,
}));

vi.mock('@/runtime/profile', () => ({
  materializeEnvSecretForService: mocks.materializeEnvSecretForService,
  resolveProfileRuntime: mocks.resolveProfileRuntime,
}));

vi.mock('@/runtime/registry', () => ({
  readAndPrune: mocks.readAndPrune,
  readLiveEntries: mocks.readLiveEntries,
}));

vi.mock('@/runtime/locks', () => ({
  checkRuntimeLock: mocks.checkRuntimeLock,
}));

vi.mock('@/cli/commands/ps', () => ({
  stopProcessEntry: mocks.stopProcessEntry,
}));

vi.mock('@/config/profile/store', () => ({
  readActiveProfile: mocks.readActiveProfile,
  loadRootConfig: mocks.loadRootConfig,
}));

vi.mock('@/config/paths', () => ({
  paths: {
    rootDir: '/tmp/lark-channel-home',
    configFile: '/tmp/lark-channel-home/config.json',
    profile: 'claude',
  },
}));

vi.mock('@/daemon/paths', () => ({
  daemonStdoutPath: (profile: string) => `/tmp/lark-channel-home/profiles/${profile}/logs/daemon/stdout.log`,
  daemonStderrPath: (profile: string) => `/tmp/lark-channel-home/profiles/${profile}/logs/daemon/stderr.log`,
}));

vi.mock('@/lark-cli/setup', () => ({
  setupLarkCli: mocks.setupLarkCli,
}));

const { runServiceRestartAll, runServiceStart, runServiceStatus, runServiceStop, runServiceUnregister } = await import('@/cli/commands/service');

describe('profile-aware service commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.adapter = {
      platformName: 'mock',
      fileExists: vi.fn(() => true),
      isRunning: vi.fn(() => false),
      servicePath: vi.fn(() => '/tmp/service'),
      install: vi.fn(async () => {}),
      start: vi.fn(() => ({ ok: true, stderr: '' })),
      stop: vi.fn(() => ({ ok: true, stderr: '' })),
      stopAndDisableAutostart: vi.fn(() => ({ ok: true, stderr: '' })),
      disableAutostart: vi.fn(() => ({ ok: true, stderr: '' })),
      restart: vi.fn(() => ({ ok: true, stderr: '' })),
      waitUntilStopped: vi.fn(async () => true),
      deleteFile: vi.fn(async () => {}),
      describeStatus: vi.fn(() => ''),
      parseStatus: vi.fn(() => ({})),
    };
    mocks.getServiceAdapter.mockReturnValue(mocks.adapter);
    mocks.matchesProfileService.mockResolvedValue(true);
    mocks.readLiveEntries.mockResolvedValue([]);
    mocks.materializeEnvSecretForService.mockResolvedValue(false);
    mocks.stopProcessEntry.mockResolvedValue('terminated');
    mocks.resolveProfileRuntime.mockResolvedValue({
      profile: 'codex-dev',
      configPath: '/tmp/lark-channel-home/config.json',
      appPaths: {
        profile: 'codex-dev',
        rootDir: '/tmp/lark-channel-home',
        larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
        larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
        profileLockFile: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
        appLockFile: (appId: string) => `/tmp/lark-channel-home/registry/locks/app/${appId}.lock`,
      },
      cfg: {
        accounts: {
          app: {
            id: 'cli_codex',
            secret: '${APP_SECRET}',
            tenant: 'feishu',
          },
        },
        agentKind: 'codex',
      },
    });
    mocks.checkRuntimeLock.mockResolvedValue({ locked: false });
    mocks.readActiveProfile.mockResolvedValue('codex-dev');
    mocks.loadRootConfig.mockResolvedValue({
      profiles: {
        'codex-dev': {},
      },
    });
  });

  describe('service startup', testServiceStartup);
  describe('foreground process conflicts', testForegroundProcessConflicts);
  describe('profile selection and restart', testProfileSelectionAndRestart);
  describe('shutdown and cleanup', testShutdownAndCleanup);
});

function testServiceStartup() {
  it('starts the OS service for the requested profile and reports the real agent', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    mocks.readAndPrune
      .mockReturnValueOnce([])
      .mockReturnValue([
        processEntry({
          id: 'p1',
          pid: 12345,
          appId: 'cli_codex',
          profileName: 'codex-dev',
          agentKind: 'codex',
          botName: 'Codex Bot',
        }),
      ]);

    await runServiceStart({ profile: 'codex-dev', skipCheckLarkCli: true });

    // Classic per-profile service pins `run --profile <profile>`.
    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('codex-dev', ['run', '--profile', 'codex-dev']);
    expect(mocks.resolveProfileRuntime).toHaveBeenNthCalledWith(1, expect.objectContaining({
      profile: 'codex-dev',
      agent: undefined,
      workspace: undefined,
      appId: undefined,
      appSecret: undefined,
      tenant: undefined,
      allowBootstrap: true,
      handleActiveBridgeMigrationConflict: expect.any(Function),
    }));
    expect(mocks.resolveProfileRuntime).toHaveBeenNthCalledWith(2, {
      profile: 'codex-dev',
      allowBootstrap: false,
    });
    expect(mocks.materializeEnvSecretForService).toHaveBeenCalledWith({ profile: 'codex-dev', config: '/tmp/lark-channel-home/config.json' });
    expect(mocks.setupLarkCli).toHaveBeenCalledWith({
      skipCheckLarkCli: true,
      bridgeConfig: expect.objectContaining({
        accounts: {
          app: {
            id: 'cli_codex',
            secret: '${APP_SECRET}',
            tenant: 'feishu',
          },
        },
        agentKind: 'codex',
      }),
      appPaths: expect.objectContaining({
        profile: 'codex-dev',
        rootDir: '/tmp/lark-channel-home',
        larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
        larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
      }),
      larkChannel: {
        profile: 'codex-dev',
        rootDir: '/tmp/lark-channel-home',
        configPath: '/tmp/lark-channel-home/config.json',
        larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
        larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
      },
    });
    expect(mocks.adapter.install).toHaveBeenCalled();
    expect(mocks.adapter.start).toHaveBeenCalled();
    expect(lines).toContain(
      '✓ 已启动  bot: Codex Bot (cli_codex)  agent: Codex CLI (codex)  进程: p1',
    );
  });

  it('uses materialized config for service preflight after env secret materialization', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const materializedCfg = {
      accounts: {
        app: {
          id: 'cli_codex',
          secret: {
            source: 'exec',
            provider: 'bridge',
            id: 'app-cli_codex',
          },
          tenant: 'feishu',
        },
      },
      agentKind: 'codex',
      secrets: {
        providers: {
          bridge: {
            source: 'exec',
            command: '/tmp/lark-channel-home/secrets-getter',
            args: [],
          },
        },
      },
    };
    mocks.materializeEnvSecretForService.mockResolvedValue(true);
    mocks.resolveProfileRuntime
      .mockResolvedValueOnce({
        profile: 'codex-dev',
        configPath: '/tmp/lark-channel-home/config.json',
        appPaths: {
          profile: 'codex-dev',
          rootDir: '/tmp/lark-channel-home',
          larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
          larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
          profileLockFile: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
          appLockFile: (appId: string) => `/tmp/lark-channel-home/registry/locks/app/${appId}.lock`,
        },
        cfg: {
          accounts: {
            app: {
              id: 'cli_codex',
              secret: '${APP_SECRET}',
              tenant: 'feishu',
            },
          },
          agentKind: 'codex',
        },
      })
      .mockResolvedValueOnce({
        profile: 'codex-dev',
        configPath: '/tmp/lark-channel-home/config.json',
        appPaths: {
          profile: 'codex-dev',
          rootDir: '/tmp/lark-channel-home',
          larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
          larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
          profileLockFile: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
          appLockFile: (appId: string) => `/tmp/lark-channel-home/registry/locks/app/${appId}.lock`,
        },
        cfg: materializedCfg,
      })
      .mockResolvedValueOnce({
        profile: 'codex-dev',
        configPath: '/tmp/lark-channel-home/config.json',
        appPaths: {
          profile: 'codex-dev',
          rootDir: '/tmp/lark-channel-home',
          larkCliConfigDir: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli',
          larkCliSourceConfigFile: '/tmp/lark-channel-home/profiles/codex-dev/lark-cli-source/config.json',
          profileLockFile: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
          appLockFile: (appId: string) => `/tmp/lark-channel-home/registry/locks/app/${appId}.lock`,
        },
        cfg: materializedCfg,
      });
    mocks.readAndPrune
      .mockReturnValueOnce([])
      .mockReturnValue([
        processEntry({
          id: 'p1',
          pid: 12345,
          appId: 'cli_codex',
          profileName: 'codex-dev',
          agentKind: 'codex',
          botName: 'Codex Bot',
        }),
      ]);

    await runServiceStart({ profile: 'codex-dev', skipCheckLarkCli: false });

    expect(mocks.resolveProfileRuntime).toHaveBeenNthCalledWith(2, {
      profile: 'codex-dev',
      config: '/tmp/lark-channel-home/config.json',
      allowBootstrap: false,
    });
    expect(mocks.setupLarkCli).toHaveBeenCalledWith(expect.objectContaining({
      bridgeConfig: materializedCfg,
    }));
    expect(mocks.setupLarkCli).not.toHaveBeenCalledWith(expect.objectContaining({
      bridgeConfig: expect.objectContaining({
        accounts: {
          app: {
            id: 'cli_codex',
            secret: '${APP_SECRET}',
            tenant: 'feishu',
          },
        },
      }),
    }));
  });
}

function testForegroundProcessConflicts() {
  it('rejects start when the requested profile is already held by a foreground run', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
      errors.push(String(line));
    });
    const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`exit:${code}`);
    });
    mocks.checkRuntimeLock.mockResolvedValue({
      locked: true,
      meta: {
        kind: 'profile',
        target: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
        profile: 'codex-dev',
        agentKind: 'codex',
        pid: 2468,
        startedAt: '2026-05-26T10:50:33.082Z',
      },
    });
    mocks.readAndPrune
      .mockReturnValueOnce([])
      .mockReturnValue([
        processEntry({
          id: 'p1',
          pid: 12345,
          appId: 'cli_codex',
          profileName: 'codex-dev',
          agentKind: 'codex',
          botName: 'Codex Bot',
        }),
      ]);

    await expect(runServiceStart({ profile: 'codex-dev', skipCheckLarkCli: true })).rejects.toThrow(
      'exit:1',
    );

    expect(mocks.adapter.install).not.toHaveBeenCalled();
    expect(mocks.adapter.start).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('当前 profile 已有 bridge 进程占用');
    expect(errors.join('\n')).toContain('pid=2468');

    exit.mockRestore();
  });

  it('stops a foreground lock holder and continues service start after interactive confirmation', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    const holder = {
      kind: 'profile' as const,
      target: '/tmp/lark-channel-home/registry/locks/profile/codex-dev.lock',
      profile: 'codex-dev',
      agentKind: 'codex' as const,
      pid: 2468,
      startedAt: '2026-05-26T10:50:33.082Z',
    };
    mocks.checkRuntimeLock
      .mockResolvedValueOnce({ locked: true, meta: holder })
      .mockResolvedValueOnce({ locked: false })
      .mockResolvedValueOnce({ locked: false });
    mocks.readAndPrune
      .mockReturnValueOnce([])
      .mockReturnValue([
        processEntry({
          id: 'p1',
          pid: 12345,
          appId: 'cli_codex',
          profileName: 'codex-dev',
          agentKind: 'codex',
          botName: 'Codex Bot',
        }),
      ]);

    await runServiceStart({
      profile: 'codex-dev',
      skipCheckLarkCli: true,
      confirmStopRuntimeLockProcess: async () => true,
    });

    expect(mocks.stopProcessEntry).toHaveBeenCalledWith({ pid: 2468 });
    expect(mocks.adapter.install).toHaveBeenCalled();
    expect(mocks.adapter.start).toHaveBeenCalled();
    expect(lines).toContain('✓ 已停止 pid 2468');
  });

  it('rejects start when another profile already holds the same app lock', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line?: unknown) => {
      errors.push(String(line));
    });
    const exit = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`exit:${code}`);
    });
    mocks.checkRuntimeLock
      .mockResolvedValueOnce({ locked: false })
      .mockResolvedValueOnce({
        locked: true,
        meta: {
          kind: 'app',
          target: '/tmp/lark-channel-home/registry/locks/app/cli_codex.lock',
          profile: 'codex-dev',
          agentKind: 'codex',
          appId: 'cli_codex',
          pid: 2468,
          startedAt: '2026-05-26T10:50:33.085Z',
        },
      });

    await expect(runServiceStart({ profile: 'codex-dev', skipCheckLarkCli: true })).rejects.toThrow(
      'exit:1',
    );

    expect(mocks.adapter.install).not.toHaveBeenCalled();
    expect(mocks.adapter.start).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('当前 app 已有 bridge 进程占用');
    expect(errors.join('\n')).toContain('app=cli_codex');

    exit.mockRestore();
  });
}

function testProfileSelectionAndRestart() {
  it('lets start perform first-run bootstrap without requiring a profile concept', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.resolveProfileRuntime.mockResolvedValue({
      profile: 'claude',
      configPath: '/tmp/lark-channel-home/config.json',
      appPaths: {
        profileLockFile: '/tmp/lark-channel-home/registry/locks/profile/claude.lock',
        appLockFile: (appId: string) => `/tmp/lark-channel-home/registry/locks/app/${appId}.lock`,
      },
      cfg: {
        accounts: {
          app: {
            id: 'cli_claude',
            secret: '${APP_SECRET}',
            tenant: 'feishu',
          },
        },
        agentKind: 'claude',
      },
    });
    mocks.readAndPrune
      .mockReturnValueOnce([])
      .mockReturnValue([
        processEntry({
          id: 'p2',
          pid: 12346,
          appId: 'cli_claude',
          profileName: 'claude',
          agentKind: 'claude',
          botName: 'Claude Bot',
        }),
      ]);

    await runServiceStart({
      agent: 'claude',
      workspace: '/repo',
      appId: 'cli_claude',
      appSecret: 'manual-secret',
      tenant: 'feishu',
      skipCheckLarkCli: true,
    });

    expect(mocks.resolveProfileRuntime).toHaveBeenNthCalledWith(1, expect.objectContaining({
      profile: undefined,
      agent: 'claude',
      workspace: '/repo',
      appId: 'cli_claude',
      appSecret: 'manual-secret',
      tenant: 'feishu',
      allowBootstrap: true,
      handleActiveBridgeMigrationConflict: expect.any(Function),
    }));
    expect(mocks.resolveProfileRuntime).toHaveBeenNthCalledWith(2, {
      profile: 'claude',
      allowBootstrap: false,
    });
    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('claude', ['run', '--profile', 'claude']);
    expect(mocks.materializeEnvSecretForService).toHaveBeenCalledWith({ profile: 'claude', config: '/tmp/lark-channel-home/config.json' });
    expect(mocks.adapter.install).toHaveBeenCalled();
    expect(mocks.adapter.start).toHaveBeenCalled();
  });

  it('uses the active profile when --profile is omitted and fails if none exists', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    (mocks.adapter.fileExists as ReturnType<typeof vi.fn>).mockReturnValue(false);

    await runServiceStatus();
    // Lifecycle commands (status/stop/restart/unregister) don't install, so
    // they pass no runArgs.
    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('codex-dev', undefined);

    mocks.readActiveProfile.mockResolvedValue(undefined);
    mocks.loadRootConfig.mockResolvedValue(undefined);
    await expect(runServiceStatus()).rejects.toThrow('active profile is required');
  });

  it('restarts only running services in the current config root and reports partial failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rootDir = '/tmp/lark-channel-home';
    const profiles = { alpha: {}, foreign: {}, foreground: {}, offline: {}, rejected: {}, work: {} };
    mocks.loadRootConfig.mockResolvedValue({ profiles });
    mocks.matchesProfileService.mockImplementation(async (profile: string) => profile !== 'foreign');

    const adapters = new Map(Object.keys(profiles).map((profile) => [profile, {
      ...mocks.adapter,
      fileExists: vi.fn(() => profile !== 'foreground'),
      isRunning: vi.fn(() => profile !== 'offline'),
      parseStatus: vi.fn(() => ({ pid: '101' })),
      restart: vi.fn(mocks.adapter.restart),
    }]));
    mocks.getServiceAdapter.mockImplementation((profile: string) => adapters.get(profile));
    const entry = (profileName: string, pid: number) => processEntry({
      id: `${profileName}-${pid}`, pid, profileName, configPath: `${rootDir}/config.json`, botName: profileName,
    });
    const entries = new Map(['alpha', 'foreground', 'work'].map((profile) => [profile, entry(profile, 101)]));
    mocks.readLiveEntries.mockImplementation(async () => [...entries.values()]);

    for (const profile of ['alpha', 'work']) {
      const adapter = adapters.get(profile)!;
      adapter.restart.mockImplementation(() => {
        mocks.readLiveEntries.mockResolvedValueOnce([...entries.values()]);
        entries.set(profile, entry(profile, 202));
        adapter.parseStatus.mockReturnValue({ pid: '202' });
        return { ok: true, stderr: '' };
      });
    }
    adapters.get('rejected')!.restart.mockReturnValue({ ok: false, stderr: 'OS rejected restart' });

    await expect(runServiceRestartAll()).resolves.toBe(1);
    expect(mocks.readActiveProfile).not.toHaveBeenCalled();
    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('work', undefined, rootDir);
    for (const profile of ['alpha', 'rejected', 'work']) {
      expect(adapters.get(profile)?.restart).toHaveBeenCalledOnce();
    }
    for (const profile of ['foreign', 'foreground', 'offline']) {
      expect(adapters.get(profile)?.restart).not.toHaveBeenCalled();
    }
    expect(mocks.adapter.start).not.toHaveBeenCalled();
    expect(mocks.adapter.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(mocks.restartUi).toHaveBeenCalledWith({ onlyIfRunning: true });
    const lines = log.mock.calls.map(([message]) => message);
    expect(lines.slice(0, 4)).toEqual([
      '正在检查后台 Bot 服务…', '正在重启 alpha…', '正在等待 alpha 重新连接飞书…', '✓ alpha 已重启',
    ]);
    expect(log).toHaveBeenCalledWith('已重启 2 个 profile，跳过 2 个，失败 2 个');
    expect(error).toHaveBeenCalledWith('✗ rejected 重启失败：OS rejected restart');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('foreign'));
  });
}

function testShutdownAndCleanup() {
  it('does not report an unchanged bot process as restarted', async () => {
    vi.mocked(mocks.adapter.isRunning).mockReturnValue(true);
    vi.mocked(mocks.adapter.parseStatus).mockReturnValue({ pid: '101' });
    mocks.readLiveEntries.mockResolvedValue([processEntry({
      pid: 101, profileName: 'codex-dev', configPath: '/tmp/lark-channel-home/config.json', botName: 'Codex',
    })]);
    const processes = new ProfileProcesses('/tmp/lark-channel-home', 0);

    await expect(processes.restartAll()).resolves.toEqual([
      { profile: 'codex-dev', status: 'failed', message: expect.stringContaining('未在规定时间内连接飞书') },
    ]);
    expect(mocks.adapter.restart).toHaveBeenCalledOnce();
  });

  it('reports a console failure even when all bots were skipped', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.loadRootConfig.mockResolvedValue(undefined);
    mocks.restartUi.mockRejectedValueOnce(new Error('启动超时'));
    await expect(runServiceRestartAll()).resolves.toBe(1);
    expect(error).toHaveBeenCalledWith('✗ Web 控制台重启失败：启动超时');
  });

  it('treats an empty batch as a successful no-op', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.loadRootConfig.mockResolvedValue(undefined);

    await expect(runServiceRestartAll()).resolves.toBe(0);
    expect(mocks.getServiceAdapter).not.toHaveBeenCalled();
  });

  it('leaves the previous console service alone when the active profile has no service', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    // Machine installed via `start --web-ui`: only the supervisor service
    // exists on disk, and it is the process hosting profile codex-dev.
    const supervisor = { ...mocks.adapter, isRunning: vi.fn(() => true) } as ServiceAdapter;
    mocks.getServiceAdapter.mockImplementation((serviceId: string) =>
      serviceId === 'supervisor'
        ? supervisor
        : { ...mocks.adapter, fileExists: vi.fn(() => false) },
    );
    mocks.readAndPrune.mockReturnValue([]);

    await runServiceStop();

    expect(supervisor.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(mocks.getServiceAdapter).toHaveBeenCalledOnce();
    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('codex-dev', undefined);
    expect(lines).toContain('bot 还没在后台运行过,无需停止。');
  });

  it('turns off autostart when stopping a registered-but-not-running service', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });

    // fileExists=true, isRunning=false — nothing to kill, but the login-time
    // autostart is still armed and would bring the daemon back by itself.
    await runServiceStop({ profile: 'codex-dev' });

    expect(mocks.adapter.disableAutostart).toHaveBeenCalled();
    expect(mocks.adapter.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(lines).toContain('  已关闭开机自启。');
  });

  it('leaves an explicit --profile target alone even when a supervisor service exists', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    const supervisor = { ...mocks.adapter, isRunning: vi.fn(() => true) } as ServiceAdapter;
    const classic = { ...mocks.adapter, fileExists: vi.fn(() => false) } as ServiceAdapter;
    mocks.getServiceAdapter.mockImplementation((serviceId: string) =>
      serviceId === 'supervisor' ? supervisor : classic,
    );

    await runServiceStop({ profile: 'codex-dev' });

    expect(supervisor.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(classic.stopAndDisableAutostart).not.toHaveBeenCalled();
    expect(lines).toContain('bot 还没在后台运行过,无需停止。');
  });

  it('allows cleanup of an explicitly named service after its profile was removed', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    mocks.loadRootConfig.mockResolvedValue({
      profiles: {
        claude: {},
      },
    });

    await runServiceStatus({ profile: 'codex-dev' });
    await runServiceUnregister({ profile: 'codex-dev' });

    expect(mocks.getServiceAdapter).toHaveBeenCalledWith('codex-dev', undefined);
    expect(mocks.adapter.deleteFile).toHaveBeenCalled();
    expect(lines).toContain('✓ 已清除后台运行注册');
    expect(lines).toContain('  (配置 / 日志 / 会话保留在 /tmp/lark-channel-home)');
  });
}

function processEntry(overrides: Partial<ProcessEntry>): ProcessEntry {
  return {
    id: 'id',
    pid: process.pid,
    appId: 'cli_test',
    tenant: 'feishu',
    profileName: 'claude',
    agentKind: 'claude',
    configPath: '/tmp/config.json',
    startedAt: new Date().toISOString(),
    version: '0.1.32',
    ...overrides,
  };
}
