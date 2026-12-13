import { localAgents } from '@/config/agent-kinds';
import { paths } from '@/config/paths';
import { loadRootConfig, readActiveProfile } from '@/config/profile/store';
import { daemonStderrPath, daemonStdoutPath } from '@/daemon/paths';
import { prepareProfileService } from '@/daemon/prepare-profile';
import { getServiceAdapter, type ServiceAdapter } from '@/daemon/service-adapter';
import type { RuntimeLockMeta } from '@/runtime/locks';
import { resolveProfileRuntime } from '@/runtime/profile';
import { type ProcessEntry, readAndPrune } from '@/runtime/registry';
import { ProfileProcesses } from '@/ui/profile/processes';

import type { StopProcessEntryResult } from './ps';
import {
  assertLockNotHeldByAnotherRuntime,
  ensureBridgeConfigured,
  formatServiceStderr,
  reportConnectAfter,
} from './service-startup';
import { restartUi } from './ui';

export interface ServiceStartOptions {
  profile?: string;
  agent?: string;
  workspace?: string;
  appId?: string;
  appSecret?: string;
  tenant?: string;
  /** Skip lark-cli auto-install + bind during `start`. */
  skipCheckLarkCli?: boolean;
  confirmStopRuntimeLockProcess?: (meta: RuntimeLockMeta) => boolean | Promise<boolean>;
  stopRuntimeLockProcess?: (
    meta: RuntimeLockMeta,
  ) => StopProcessEntryResult | Promise<StopProcessEntryResult>;
}

export interface ServiceProfileOptions {
  profile?: string;
}

/** Find the live registry entry (with botName) for a classic profile, if any. */
async function lookupProfileEntry(profile: string): Promise<ProcessEntry | undefined> {
  const runtime = await maybeResolveProfileRuntime(profile);
  const appId = runtime?.cfg.accounts?.app?.id;
  if (!appId) return undefined;
  return readAndPrune().find(
    (e) => e.appId === appId && e.profileName === profile && Boolean(e.botName),
  );
}

/**
 * Resolve the adapter for the current platform, or exit with a helpful
 * message. All service-level commands gate on this.
 */
function requireAdapter(cmdName: string, serviceId: string, runArgs?: string[]): ServiceAdapter {
  const adapter = getServiceAdapter(serviceId, runArgs);
  if (!adapter) {
    console.error(`${cmdName}: 当前系统不支持后台运行。`);
    console.error('  目前支持: macOS (launchd) / Linux (systemd) / Windows (Task Scheduler)');
    process.exit(1);
  }
  return adapter;
}

/**
 * `bridge start` — install (write file + reload) then start.
 *
 * Always re-installs so that `process.execPath` (current node binary)
 * and `process.env.PATH` reflect the user's current shell — important if
 * they've switched runtime versions or updated their PATH since last install.
 */
export async function runServiceStart(opts: ServiceStartOptions = {}): Promise<void> {
  const runtime = await ensureBridgeConfigured(opts);
  const { profile, cfg, appPaths } = runtime;
  const adapter = requireAdapter('start', profile, ['run', '--profile', profile]);
  await assertLockNotHeldByAnotherRuntime('profile', appPaths.profileLockFile, adapter, opts);
  await assertLockNotHeldByAnotherRuntime(
    'app',
    appPaths.appLockFile(cfg.accounts.app.id),
    adapter,
    opts,
  );
  await prepareProfileService(runtime, opts.skipCheckLarkCli);

  await adapter.install();

  // If already running, stop first so start operations don't race.
  if (adapter.isRunning()) {
    console.log('检测到旧 bot 实例,先停掉再重启...');
    const r = await adapter.stop();
    if (!r.ok) {
      console.warn(`⚠ 停止旧实例时有警告(继续重启):\n${formatServiceStderr(r.stderr)}`);
    }
    // Stop is async at the OS level (especially launchd) — wait until it
    // really takes effect before start, otherwise some platforms refuse.
    const ok = await adapter.waitUntilStopped();
    if (!ok) {
      console.error('✗ 旧 bot 实例没有完全停止。请稍后重试,或:');
      console.error('  unregister  # 强制清除注册');
      console.error('  start       # 再次启动');
      process.exit(1);
    }
  }

  await reportConnectAfter('started', profile, adapter.start);
}

/**
 * `bridge stop` — stop AND prevent auto-restart on next boot.
 *
 * Uses stopAndDisableAutostart so the semantics match on both platforms:
 *  - launchd: bootout + `launchctl disable` (bootout alone is session-scoped:
 *    the plist's RunAtLoad would bring the daemon back at the next login)
 *  - systemd: `disable --now` (stop + remove autostart symlinks)
 *
 * If the user just wants to bounce the service (keep autostart),
 * `restart` is the right command.
 */
export async function runServiceStop(opts: ServiceProfileOptions = {}): Promise<void> {
  const profile = await resolveServiceProfile(opts.profile);
  const adapter = requireAdapter('stop', profile);
  if (!adapter.fileExists()) {
    console.log('bot 还没在后台运行过,无需停止。');
    return;
  }
  if (!adapter.isRunning()) {
    // Not running now, but the registration may still carry login-time
    // autostart (launchd RunAtLoad / systemd WantedBy) — which is exactly how
    // a "stopped" daemon comes back on its own. Make `stop` mean stopped.
    const r = await adapter.disableAutostart();
    console.log('bot 当前没在后台运行。');
    if (r.ok) console.log('  已关闭开机自启。');
    return;
  }

  // Snapshot bot info BEFORE stop so the success message can name
  // exactly which bot got stopped. Reading after would race the
  // unregisterSync the daemon fires on shutdown.
  const entry = await lookupProfileEntry(profile);

  const r = await adapter.stopAndDisableAutostart();
  if (!r.ok) {
    console.error(`✗ 停止失败:\n${formatServiceStderr(r.stderr)}`);
    process.exit(1);
  }
  if (entry) {
    console.log(`✓ bot ${entry.botName} (${entry.appId}) 已停止运行`);
  } else {
    console.log('✓ bot 已停止运行');
  }
  console.log('  通过 `start` 可再次重启');
}

// 单个 Profile 的重启不影响共享控制台；已安装但停止的服务直接启动。
export async function runServiceRestart(opts: ServiceProfileOptions = {}): Promise<void> {
  const profile = await resolveServiceProfile(opts.profile);
  const adapter = requireAdapter('restart', profile);
  if (!adapter.fileExists()) {
    console.error('bot 还没在后台运行过。请先运行 `start` 启动。');
    process.exit(1);
  }
  if (adapter.isRunning()) {
    console.log(`正在重启 ${profile}…`);
    await reportConnectAfter('restarted', profile, adapter.restart);
    return;
  }
  console.log(`${profile} 未运行，正在启动…`);
  await reportConnectAfter('started', profile, adapter.start);
}

export async function runServiceRestartAll(): Promise<number> {
  console.log('正在检查后台 Bot 服务…');
  let failed = false;
  try {
    const results = await new ProfileProcesses(paths.rootDir).restartAll((event) => {
      const { profile, status } = event;
      if (status === 'restarting') console.log(`正在重启 ${profile}…`);
      if (status === 'connecting') console.log(`正在等待 ${profile} 重新连接飞书…`);
      if (status === 'restarted') console.log(`✓ ${profile} 已重启`);
      if (status === 'skipped') console.log(`  ${profile} 已跳过：${event.message}`);
      if (status === 'failed') console.error(`✗ ${profile} 重启失败：${event.message}`);
    });
    const restarted = results.filter((item) => item.status === 'restarted').length;
    const skipped = results.filter((item) => item.status === 'skipped').length;
    const failures = results.length - restarted - skipped;
    console.log(`已重启 ${restarted} 个 profile，跳过 ${skipped} 个，失败 ${failures} 个`);
    failed = failures > 0;
  } catch (error) {
    console.error(`✗ 后台 Bot 批量重启失败：${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  }

  // 控制台独立于 Bot。即使部分 Bot 失败，也要让用户能在新控制台中排查。
  console.log('正在检查 Web 控制台…');
  try {
    await restartUi({ onlyIfRunning: true });
  } catch (error) {
    console.error(`✗ Web 控制台重启失败：${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  }
  return failed ? 1 : 0;
}

/** `bridge status` — report whether the daemon is running, with pid + log paths. */
export async function runServiceStatus(opts: ServiceProfileOptions = {}): Promise<void> {
  const profile = await resolveServiceProfile(opts.profile);
  const adapter = requireAdapter('status', profile);
  if (!adapter.fileExists()) {
    console.log('bot 当前没在后台运行(从未启动过)');
    console.log(`  通过 \`start\` 启动`);
    return;
  }
  if (!adapter.isRunning()) {
    console.log('bot 当前没在后台运行');
    console.log(`  通过 \`start\` 重新启动`);
    return;
  }

  const entry = await lookupProfileEntry(profile);

  const { pid, lastExit } = adapter.parseStatus(adapter.describeStatus());

  if (entry) {
    console.log(`✓ bot ${entry.botName} (${entry.appId}) 正在后台运行`);
    if (entry.agentKind)
      console.log(`  Agent: ${localAgents[entry.agentKind].displayName} (${entry.agentKind})`);
  } else {
    console.log('✓ bot 正在后台运行');
  }
  if (pid) console.log(`  进程 ID: ${pid}`);
  console.log('  日志:');
  console.log(`    ${daemonStdoutPath(profile)}`);
  console.log(`    ${daemonStderrPath(profile)}`);
  // -1 is launchd's "no meaningful exit recorded" marker; hide it.
  if (lastExit && lastExit !== '-1') console.log(`  上次退出码: ${lastExit}`);
}

/**
 * `bridge unregister` — stop, disable autostart, and remove the service
 * definition file.
 *
 * Idempotent. Leaves ~/.lark-channel/ state untouched (keystore, sessions,
 * logs etc) — that's the user's data, not service-manager hooks.
 */
export async function runServiceUnregister(opts: ServiceProfileOptions = {}): Promise<void> {
  const profile = await resolveServiceProfile(opts.profile);
  const adapter = requireAdapter('unregister', profile);
  if (!adapter.fileExists()) {
    console.log('bot 还没在后台运行过,无需清理。');
    return;
  }
  if (adapter.isRunning()) {
    const r = await adapter.stopAndDisableAutostart();
    if (!r.ok) {
      console.warn(`⚠ 停止 bot 时有警告(继续清理):\n${formatServiceStderr(r.stderr)}`);
    } else {
      console.log(`✓ 已停止 bot`);
    }
  }
  await adapter.deleteFile();
  console.log('✓ 已清除后台运行注册');
  console.log(`  (配置 / 日志 / 会话保留在 ${paths.rootDir})`);
}

async function resolveServiceProfile(explicitProfile: string | undefined): Promise<string> {
  if (explicitProfile) return explicitProfile;
  const root = await loadRootConfig(paths.configFile);
  const profile = (await readActiveProfile(paths.rootDir)) ?? root?.activeProfile;
  if (!profile) {
    throw new Error('active profile is required for service command; pass --profile <name>');
  }
  if (root && !root.profiles[profile]) throw new Error(`profile not found: ${profile}`);
  return profile;
}

async function maybeResolveProfileRuntime(
  profile: string,
): Promise<Awaited<ReturnType<typeof resolveProfileRuntime>> | undefined> {
  try {
    return await resolveProfileRuntime({ profile, allowBootstrap: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/profile not found|config not initialized|active profile is required/i.test(message)) {
      return undefined;
    }
    throw err;
  }
}
