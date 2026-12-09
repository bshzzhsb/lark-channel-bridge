import { randomBytes } from 'node:crypto';
import { platform } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { resolveAppPaths } from '@/config/app-paths';
import { configureLogger } from '@/core/logger';
import { mergeProcessEnv, spawnProcess } from '@/platform/spawn';
import { acquireHostLock, type HostLock } from '@/runtime/host-lock';
import { isAlive } from '@/runtime/registry';
import { INTERNAL_ROUTES } from '@/ui/internal-routes';
import { startUiServer } from '@/ui/server';
import { callLocal, readUiSidecar, removeUiSidecar, type UiSidecar, writeUiSidecar } from '@/ui/sidecar';

import pkg from '../../../package.json';

export interface RunUiOptions {
  profile?: string;
  print?: boolean;
}

const CLI_TIMEOUT_MS = 10_000;

export async function runUi(opts: RunUiOptions = {}): Promise<void> {
  const sidecar = await runningConsole(resolveAppPaths().hostUiFile);
  if (!sidecar) {
    console.error('未检测到运行中的控制台，请先运行 `lark-channel-bridge web-ui`。');
    process.exitCode = 1;
    return;
  }
  if (opts.print) {
    console.log(sidecar.url);
    return;
  }
  console.log(`打开控制台：${sidecar.url}`);
  openBrowser(sidecar.url);
}

export async function runWebUi(): Promise<void> {
  const paths = resolveAppPaths();
  await withCommandLock(paths.hostLockFile, async () => {
    const existing = await runningConsole(paths.hostUiFile);
    if (existing) {
      console.log(existing.url);
      return;
    }
    const entry = process.argv[1];
    if (!entry) throw new Error('无法找到 CLI 入口');
    const child = spawnProcess(process.execPath, [resolve(entry), 'web-ui', 'serve'], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: mergeProcessEnv(process.env, { LARK_CHANNEL_HOME: resolve(paths.rootDir) }),
    });
    let error: Error | undefined;
    child.once('error', (err) => { error = err; });
    child.unref();
    const deadline = Date.now() + CLI_TIMEOUT_MS;
    do {
      const ready = await runningConsole(paths.hostUiFile);
      if (ready) {
        console.log(ready.url);
        return;
      }
      if (error) throw error;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error(`控制台未能启动。请确认旧版控制台已退出，并查看 ${paths.hostLogsDir}`);
  });
}

export async function stopWebUi(): Promise<void> {
  const paths = resolveAppPaths();
  await withCommandLock(paths.hostLockFile, async () => {
    const sidecar = await runningConsole(paths.hostUiFile);
    if (!sidecar) {
      console.log('控制台当前未运行。');
      return;
    }
    const response = await callLocal(sidecar, INTERNAL_ROUTES.shutdown, 'POST', undefined, CLI_TIMEOUT_MS);
    if (response.status !== 200) throw new Error('停止控制台失败');
    const deadline = Date.now() + CLI_TIMEOUT_MS;
    do {
      if (!isAlive(sidecar.pid)) {
        console.log('✓ 控制台已停止');
        return;
      }
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error('控制台未在规定时间内退出');
  });
}

/** Internal entry point of the detached console process. */
export async function serveWebUi(): Promise<void> {
  const paths = resolveAppPaths();
  const lock = await acquireHostLock(paths.hostLockFile);
  if (!lock) return;
  configureLogger({ logsDir: paths.hostLogsDir });
  const instance = randomBytes(16).toString('hex');
  let server: Awaited<ReturnType<typeof startUiServer>> | undefined;
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      await server?.close();
      if ((await readUiSidecar(paths.hostUiFile))?.instance === instance) {
        await removeUiSidecar(paths.hostUiFile);
      }
    } finally {
      await lock.release();
    }
  };
  const stop = () => void close().then(() => process.exit(0), () => process.exit(1));
  try {
    server = await startUiServer({
      version: pkg.version,
      rootDir: paths.rootDir,
      consoleLifecycle: { instance, stop },
    });
    await writeUiSidecar(paths.hostUiFile, server, { kind: 'console', instance });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    await close();
    throw err;
  }
}

async function runningConsole(uiFile: string): Promise<UiSidecar | undefined> {
  const sidecar = await readUiSidecar(uiFile);
  if (sidecar?.kind !== 'console' || !isAlive(sidecar.pid)) return undefined;
  const result = await callLocal(sidecar, INTERNAL_ROUTES.health, 'GET', undefined, 500).catch(() => undefined);
  if (result?.status === 200 && (result.body as { instance?: string })?.instance === sidecar.instance) return sidecar;
  return undefined;
}

/** Serialize simultaneous start and stop commands without holding the lifetime lock. */
async function withCommandLock(target: string, action: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + CLI_TIMEOUT_MS;
  let lock: HostLock | null;
  do {
    lock = await acquireHostLock(`${target}.command`);
    if (lock) break;
    await delay(100);
  } while (Date.now() < deadline);
  if (!lock) throw new Error('另一条控制台命令仍在运行，请稍后重试');
  try {
    await action();
  } finally {
    await lock.release();
  }
}

function openBrowser(url: string): void {
  const os = platform();
  const [cmd, args] =
    os === 'darwin'
      ? ['open', [url]]
      : os === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawnProcess(cmd as string, args as string[], { stdio: 'ignore' });
    child.on('error', () => console.log('若浏览器未自动打开，请手动访问上面的地址。'));
    child.unref();
  } catch {
    console.log('无法自动打开浏览器，请手动访问上面的地址。');
  }
}
