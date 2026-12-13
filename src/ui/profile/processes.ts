import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { type AppPaths, resolveAppPaths } from '@/config/app-paths';
import { loadRootConfig } from '@/config/profile/store';
import { isComplete } from '@/config/schema';
import { serviceProfileId } from '@/daemon/paths';
import { prepareProfileService } from '@/daemon/prepare-profile';
import { getServiceAdapter, matchesProfileService, type ServiceAdapter } from '@/daemon/service-adapter';
import { acquireProfileRuntimeLock, checkRuntimeLock, RuntimeLockConflictError } from '@/runtime/locks';
import { resolveProfileRuntime } from '@/runtime/profile';
import { isAlive, type ProcessEntry, readLiveEntries } from '@/runtime/registry';

import { HttpError } from '../http';
import { INTERNAL_ROUTES } from '../internal-routes';
import { callLocal, readUiSidecar, type UiSidecar } from '../sidecar';

export type ProfileRestartResult = { profile: string } & (
  | { status: 'restarted' }
  | { status: 'skipped'; message: string }
  | { status: 'failed'; message: string }
);

type RestartProgress = (event: ProfileRestartResult | {
  profile: string;
  status: 'restarting' | 'connecting';
}) => void;

export class ProfileProcesses {
  private readonly operations = new Map<string, Promise<unknown>>();
  private restartBatch?: Promise<ProfileRestartResult[]>;

  constructor(
    private readonly rootDir?: string,
    private readonly timeoutMs = 30_000,
  ) {}

  async list(): Promise<ProcessEntry[]> {
    const paths = resolveAppPaths({ rootDir: this.rootDir });
    const root = await loadRootConfig(paths.configFile);
    if (!root) return [];
    const entries = await readLiveEntries(paths.userRegistryFile);
    const found = new Map<string, ProcessEntry>();
    for (const entry of entries) {
      if (
        Object.hasOwn(root.profiles, entry.profileName) &&
        resolve(entry.configPath) === resolve(paths.configFile)
      ) {
        found.set(entry.profileName, entry);
      }
    }
    return [...found.values()];
  }

  async find(profile: string): Promise<ProcessEntry | undefined> {
    return (await this.list()).find((entry) => entry.profileName === profile);
  }

  start(profile: string): Promise<void> {
    return this.serialize(profile, () => this.startService(profile));
  }

  /** 重启运行中的 Profile：后台服务就地重启并保留自启，前台进程先停后转为后台启动。 */
  restart(profile: string): Promise<void> {
    return this.serialize(profile, async () => {
      const entry = await this.find(profile);
      if (!entry) throw new HttpError(409, 'profile 未运行');

      const paths = this.paths(profile);
      const endpoint = await this.endpoint(entry);
      const adapter = getServiceAdapter(profile, ['run', '--profile', profile], paths.rootDir);
      const ownership = await this.inspectServiceOwnership(profile, paths.rootDir, adapter, entry, endpoint);

      if (ownership?.kind === 'owned') {
        if (!ownership.matches) throw new HttpError(409, '后台服务的配置目录或启动命令已变化');
        const result = await ownership.adapter.restart();
        if (!result.ok)
          throw new HttpError(502, result.stderr.trim() || `${ownership.adapter.platformName} 重启失败`);
        if (!(await this.waitForServiceReady(profile, ownership.adapter, entry.id)))
          throw new HttpError(504, `后台服务未在规定时间内上线，请查看 ${ownership.adapter.platformName} 日志`);
        return;
      }

      if (!adapter) throw new HttpError(400, '当前系统不支持后台运行，请在终端手动重启');
      if (ownership && !ownership.matches) throw new HttpError(409, '同名后台服务指向其他配置目录或启动命令');

      await this.stopForeground(entry, endpoint);
      await this.waitUntilExited(profile, entry.pid);
      await this.startService(profile);
    });
  }

  private async inspectServiceOwnership(
    profile: string,
    rootDir: string,
    adapter: ServiceAdapter | null,
    entry?: ProcessEntry,
    endpoint?: UiSidecar,
  ) {
    if (!adapter?.fileExists()) return undefined;
    const matches = await matchesProfileService(profile, rootDir);
    const running = adapter.isRunning();
    const pid = running ? adapter.parseStatus(adapter.describeStatus()).pid : undefined;
    const ownsProcess = Boolean(
      entry && (pid ? Number(pid) === entry.pid : endpoint?.serviceId === serviceProfileId(profile)),
    );
    if (ownsProcess || (!entry && matches)) {
      return { kind: 'owned' as const, adapter, matches, active: running || ownsProcess };
    }
    if (entry && running && !pid && (matches || endpoint?.serviceId)) {
      throw new HttpError(409, '无法确认后台服务归属，请用当前版本重新注册该 profile 的后台服务');
    }
    return { kind: 'other' as const, adapter, matches, active: false };
  }

  private async waitUntilExited(profile: string, pid: number): Promise<void> {
    if (!(await this.waitFor(async () => !isAlive(pid) && !(await this.find(profile))))) {
      throw new HttpError(504, 'profile 未在规定时间内退出');
    }
  }

  private async startService(profile: string): Promise<void> {
    if (await this.find(profile)) return;
    const paths = this.paths(profile);
    const adapter = getServiceAdapter(profile, ['run', '--profile', profile], paths.rootDir);
    if (!adapter) throw new HttpError(400, '当前系统不支持后台运行');
    const installed = adapter.fileExists();
    if (installed && !(await matchesProfileService(profile, paths.rootDir))) {
      throw new HttpError(409, '同名后台服务指向其他配置目录或启动命令');
    }
    if (!installed || !adapter.isRunning()) {
      const runtime = await resolveProfileRuntime({
        config: paths.configFile,
        profile,
        allowBootstrap: false,
      });
      if (!isComplete(runtime.cfg)) throw new HttpError(400, `profile 配置不完整：${profile}`);
      await this.assertUnlocked(paths.profileLockFile);
      await this.assertUnlocked(paths.appLockFile(runtime.cfg.accounts.app.id));
      await prepareProfileService(runtime);
      if (!installed) await adapter.install();
      const result = await adapter.start();
      if (!result.ok)
        throw new HttpError(502, result.stderr.trim() || `${adapter.platformName} 启动失败`);
    }

    if (!(await this.waitForServiceReady(profile, adapter)))
      throw new HttpError(504, `后台服务未在规定时间内上线，请查看 ${adapter.platformName} 日志`);
  }

  private async waitForServiceReady(
    profile: string,
    adapter: ServiceAdapter,
    previousId?: string,
  ): Promise<boolean> {
    return this.waitFor(async () => {
      const entry = await this.find(profile);
      if (!entry || (previousId && entry.id === previousId)) return false;
      const endpoint = await this.endpoint(entry);
      const pid = adapter.parseStatus(adapter.describeStatus()).pid;
      if (pid && Number(pid) !== entry.pid) return false;
      if (!pid && endpoint?.serviceId !== serviceProfileId(profile)) return false;
      if (endpoint) {
        return (
          (
            await callLocal(endpoint, INTERNAL_ROUTES.health, 'GET', undefined, 1000).catch(
              () => undefined,
            )
          )?.status === 200
        );
      }
      return Boolean(entry.botName);
    });
  }

  stop(profile: string): Promise<void> {
    return this.serialize(profile, async () => {
      const entry = await this.find(profile);
      const paths = this.paths(profile);
      const endpoint = entry && (await this.endpoint(entry));
      const adapter = getServiceAdapter(profile, undefined, paths.rootDir);
      const ownership = await this.inspectServiceOwnership(profile, paths.rootDir, adapter, entry, endpoint);

      if (ownership?.kind === 'owned') {
        if (!ownership.matches) throw new HttpError(409, '后台服务的配置目录或启动命令已变化');
        const result = await (ownership.active
          ? ownership.adapter.stopAndDisableAutostart()
          : ownership.adapter.disableAutostart());
        if (!result.ok)
          throw new HttpError(502, result.stderr.trim() || `${ownership.adapter.platformName} 停止失败`);
        if (!(await ownership.adapter.waitUntilStopped()))
          throw new HttpError(504, '后台服务未在规定时间内退出');
      } else if (entry) {
        await this.stopForeground(entry, endpoint);
      }

      if (entry) await this.waitUntilExited(profile, entry.pid);
    });
  }

  restartAll(progress?: RestartProgress): Promise<ProfileRestartResult[]> {
    this.restartBatch ??= this.restartRunningServices(progress).finally(() => {
      this.restartBatch = undefined;
    });
    return this.restartBatch;
  }

  async request(
    entry: ProcessEntry,
    path: string,
    method: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const endpoint = await this.endpoint(entry);
    if (!endpoint) throw unavailable(entry.profileName);
    try {
      const response = await callLocal(endpoint, path, method, body);
      if (response.status === 401) throw unavailable(entry.profileName);
      return response;
    } catch {
      throw unavailable(entry.profileName);
    }
  }

  /** Keep another process from starting against a config while an offline edit persists. */
  async editOffline<T>(profile: string, edit: () => Promise<T>): Promise<T> {
    const config = await loadRootConfig(this.paths(profile).configFile);
    const kind = config?.profiles[profile]?.agentKind;
    if (!kind) throw new HttpError(404, `profile not found: ${profile}`);
    const lock = await acquireProfileRuntimeLock(this.paths(profile), kind).catch((err) => {
      if (err instanceof RuntimeLockConflictError)
        throw new HttpError(409, 'profile 正在启动或退出，请稍后重试');
      throw err;
    });
    try {
      return await edit();
    } finally {
      await lock.release();
    }
  }

  private async restartRunningServices(progress?: RestartProgress): Promise<ProfileRestartResult[]> {
    const paths = resolveAppPaths({ rootDir: this.rootDir });
    const root = await loadRootConfig(paths.configFile);
    const results: ProfileRestartResult[] = [];
    for (const profile of Object.keys(root?.profiles ?? {}).sort((a, b) => a.localeCompare(b))) {
      let result: ProfileRestartResult;
      try {
        result = await this.serialize(profile, () => this.restartRunningService(profile, progress));
      } catch (err) {
        result = { profile, status: 'failed', message: err instanceof Error ? err.message : String(err) };
      }
      // CLI 逐项输出，Web 批量操作仍返回完整结果。
      results.push(result);
      progress?.(result);
    }
    return results;
  }

  private async restartRunningService(profile: string, progress?: RestartProgress): Promise<ProfileRestartResult> {
    const { rootDir } = this.paths(profile);
    const adapter = getServiceAdapter(profile, undefined, rootDir);
    if (!adapter) throw new Error('当前系统不支持后台运行');
    const skipped = { profile, status: 'skipped', message: '没有运行中的后台服务' } as const;
    if (!adapter.fileExists() || !adapter.isRunning()) return skipped;

    const before = await this.find(profile);
    if (!(await matchesProfileService(profile, rootDir))) {
      throw new Error('无法确认后台服务归属，请检查同名服务的配置目录和启动命令');
    }

    // On macOS isRunning() checks whether the job is loaded. A loaded job may have no process.
    const pid = Number(adapter.parseStatus(adapter.describeStatus()).pid ?? 0);
    if (process.platform === 'darwin' ? pid <= 0 : !adapter.isRunning()) return skipped;

    progress?.({ profile, status: 'restarting' });
    const result = await adapter.restart();
    if (!result.ok) throw new Error(result.stderr.trim() || `${adapter.platformName} 重启失败`);

    progress?.({ profile, status: 'connecting' });
    const ready = await this.waitFor(async () => {
      const entry = await this.find(profile);
      if (!entry?.botName || entry.id === before?.id || entry.pid === pid) return false;
      const servicePid = Number(adapter.parseStatus(adapter.describeStatus()).pid);
      return (
        servicePid === entry.pid || (await this.endpoint(entry))?.serviceId === serviceProfileId(profile)
      );
    });
    if (!ready) throw new Error(`新进程未在规定时间内连接飞书，请查看 ${adapter.platformName} 日志`);
    return { profile, status: 'restarted' };
  }

  private async endpoint(entry: ProcessEntry): Promise<UiSidecar | undefined> {
    const sidecar = await readUiSidecar(this.paths(entry.profileName).uiFile);
    if (sidecar?.kind === 'profile' && sidecar.pid === entry.pid && sidecar.instance === entry.id)
      return sidecar;
    return undefined;
  }

  private async stopForeground(entry: ProcessEntry, endpoint?: UiSidecar): Promise<void> {
    if (!endpoint || endpoint.serviceId || (await this.find(entry.profileName))?.id !== entry.id) {
      throw unavailable(entry.profileName);
    }
    const response = await this.request(entry, INTERNAL_ROUTES.shutdown, 'POST');
    if (response.status !== 200) throw unavailable(entry.profileName);
  }

  private paths(profile: string): AppPaths {
    return resolveAppPaths({ rootDir: this.rootDir, profile });
  }

  private async assertUnlocked(file: string): Promise<void> {
    const lock = await checkRuntimeLock(file);
    if (lock.locked) throw new HttpError(409, 'profile 或飞书应用已被其他运行进程占用');
  }

  private async waitFor(check: () => Promise<boolean>): Promise<boolean> {
    const deadline = Date.now() + this.timeoutMs;
    do {
      if (await check()) return true;
      await delay(200);
    } while (Date.now() < deadline);
    return false;
  }

  private async serialize<T>(profile: string, action: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(profile);
    const operation = previous ? previous.catch(() => undefined).then(action) : action();
    this.operations.set(profile, operation);
    try {
      return await operation;
    } finally {
      if (this.operations.get(profile) === operation) this.operations.delete(profile);
    }
  }
}

function unavailable(profile: string): HttpError {
  return new HttpError(503, `profile「${profile}」的实时管理接口不可用，请确认它由当前版本启动后重试`);
}
