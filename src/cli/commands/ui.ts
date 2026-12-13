import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { platform } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { type AppPaths, resolveAppPaths } from '@/config/app-paths';
import { configureLogger } from '@/core/logger';
import { mergeProcessEnv, spawnProcess } from '@/platform/spawn';
import { acquireHostLock, type HostLock } from '@/runtime/host-lock';
import { isAlive } from '@/runtime/registry';
import { CONSOLE_PORT, resolvePublicOrigin, type WebUiOptions } from '@/ui/console-binding';
import { INTERNAL_ROUTES } from '@/ui/internal-routes';
import { startUiServer } from '@/ui/server';
import { callLocal, readUiSidecar, removeUiSidecar, type UiSidecar, writeUiSidecar } from '@/ui/sidecar';

import pkg from '../../../package.json';

export interface RunUiOptions {
  print?: boolean;
  network?: boolean;
}

const CLI_TIMEOUT_MS = 15_000;
const TOKEN_REQUEST = 'console:request-token';

function networkUrl(sidecar: UiSidecar) {
  return sidecar.publicOrigin && `${sidecar.publicOrigin}/?token=${sidecar.token}`;
}

function printConsole(sidecar: UiSidecar) {
  console.log(sidecar.url);
  if (sidecar.publicOrigin) console.log(`Network: ${networkUrl(sidecar)}`);
}

export async function runUi(opts: RunUiOptions = {}): Promise<void> {
  const sidecar = await runningConsole(resolveAppPaths().hostUiFile);
  if (!sidecar) {
    console.error('未检测到运行中的控制台，请先运行 `lark-channel-bridge ui start`。');
    process.exitCode = 1;
    return;
  }
  const url = opts.network ? networkUrl(sidecar) : sidecar.url;
  if (!url) throw new Error('请先配置外部 HTTPS 代理并使用 ui start --public-origin <来源> 启动。');
  if (opts.print) {
    console.log(url);
    return;
  }
  console.log(`打开控制台：${url}`);
  openBrowser(url);
}

export async function startUi(opts: WebUiOptions = {}): Promise<void> {
  const paths = resolveAppPaths();
  const publicOrigin = resolvePublicOrigin(opts.publicOrigin);
  await withCommandLock(paths.hostLockFile, async () => {
    const existing = await runningConsole(paths.hostUiFile);
    if (existing) {
      if (existing.port !== CONSOLE_PORT || (publicOrigin && existing.publicOrigin !== publicOrigin)) {
        throw new Error('控制台已使用其他地址或端口运行，请使用 lark-channel-bridge ui restart 切换。');
      }
      printConsole(existing);
      return;
    }
    printConsole(await launchConsole(paths, publicOrigin));
  });
}

export async function restartUi(opts: WebUiOptions & { onlyIfRunning?: boolean; rotateToken?: boolean } = {}): Promise<void> {
  const paths = resolveAppPaths();
  // 停机前校验新来源，避免参数错误导致现有控制台不可用。
  const publicOrigin = resolvePublicOrigin(opts.publicOrigin);
  // 持有同一把命令锁直到新实例就绪，防止其他启停命令插入。
  await withCommandLock(paths.hostLockFile, async () => {
    const existing = await runningConsole(paths.hostUiFile);
    if (!existing && opts.onlyIfRunning) {
      console.log('  Web 控制台已跳过：未检测到运行中的实例');
      return;
    }
    if (existing) {
      console.log(`正在停止 Web 控制台（PID ${existing.pid}）…`);
      await shutdownConsole(existing);
    }
    console.log('正在启动 Web 控制台，等待就绪…');
    // 只继承已通过健康检查且访问来源不变的实例令牌。停止后重新启动不读取旧令牌。
    const origin = publicOrigin ?? existing?.publicOrigin;
    const reuse = existing && !opts.rotateToken && origin === existing.publicOrigin;
    const ready = await launchConsole(paths, origin, reuse ? existing.token : undefined);
    console.log(`✓ Web 控制台已就绪（PID ${ready.pid}）`);
    printConsole(ready);
  });
}

async function launchConsole(paths: AppPaths, publicOrigin?: string, inheritedToken?: string): Promise<UiSidecar> {
  const entry = process.argv[1];
  if (!entry) throw new Error('无法找到 CLI 入口');
  const args = [resolve(entry), 'ui', 'serve'];
  if (publicOrigin) args.push('--public-origin', publicOrigin);
  if (inheritedToken) args.push('--inherit-token');
  const child = spawnProcess(process.execPath, args, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: mergeProcessEnv(process.env, { LARK_CHANNEL_HOME: resolve(paths.rootDir) }),
  });
  let error: Error | undefined;
  child.once('error', (err) => { error = err; });
  // 等子进程装好监听再通过 IPC 传递令牌，避免令牌进入命令行或环境变量。
  child.on('message', (message) => {
    if (inheritedToken && message === TOKEN_REQUEST) {
      child.send(inheritedToken, (err) => { if (err) error = err; });
    } else if (typeof message === 'string') {
      error = new Error(message);
    }
  });
  child.channel?.unref();
  child.unref();
  const deadline = Date.now() + CLI_TIMEOUT_MS;
  do {
    const ready = await runningConsole(paths.hostUiFile);
    if (ready && ready.pid === child.pid) return ready;
    if (error) throw error;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`控制台未能启动。请确认旧版控制台已退出，并查看 ${paths.hostLogsDir}`);
}

export async function stopUi(): Promise<void> {
  const paths = resolveAppPaths();
  await withCommandLock(paths.hostLockFile, async () => {
    const sidecar = await runningConsole(paths.hostUiFile);
    if (!sidecar) {
      console.log('控制台当前未运行。');
      return;
    }
    await shutdownConsole(sidecar);
    console.log('✓ 控制台已停止');
  });
}

async function shutdownConsole(sidecar: UiSidecar): Promise<void> {
  const response = await callLocal(sidecar, INTERNAL_ROUTES.shutdown, 'POST', undefined, CLI_TIMEOUT_MS);
  if (response.status !== 200) throw new Error('停止控制台失败');
  const deadline = Date.now() + CLI_TIMEOUT_MS;
  do {
    if (!isAlive(sidecar.pid)) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error('控制台未在规定时间内退出');
}

async function receiveConsoleToken(): Promise<string> {
  if (!process.connected || !process.send) throw new Error('控制台令牌需要通过父进程传递');
  const response = once(process, 'message', { signal: AbortSignal.timeout(CLI_TIMEOUT_MS) });
  process.send(TOKEN_REQUEST);
  const [token] = await response;
  if (typeof token !== 'string') throw new Error('未收到控制台令牌');
  return token;
}

/** Internal entry point of the detached console process. */
export async function serveUi(opts: WebUiOptions & { inheritToken?: boolean } = {}): Promise<void> {
  const paths = resolveAppPaths();
  const publicOrigin = resolvePublicOrigin(opts.publicOrigin);
  const inheritedToken = opts.inheritToken ? await receiveConsoleToken() : undefined;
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
      port: CONSOLE_PORT,
      publicOrigin,
      consoleLifecycle: { instance, inheritedToken, stop },
    });
    await writeUiSidecar(paths.hostUiFile, server, { kind: 'console', instance, publicOrigin });
    if (process.connected) process.disconnect();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    if (process.connected) process.send?.((err as Error).message);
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

/** Serialize console lifecycle commands without holding the lifetime lock. */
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
