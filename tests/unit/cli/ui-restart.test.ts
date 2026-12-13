import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { restartUi, startUi } from '@/cli/commands/ui';
import { spawnProcess } from '@/platform/spawn';
import { acquireHostLock } from '@/runtime/host-lock';
import { isAlive } from '@/runtime/registry';
import { INTERNAL_ROUTES } from '@/ui/internal-routes';
import { callLocal, readUiSidecar, type UiSidecar } from '@/ui/sidecar';

vi.mock('@/runtime/host-lock', () => ({ acquireHostLock: vi.fn() }));
vi.mock('@/runtime/registry', () => ({ isAlive: vi.fn() }));
vi.mock('@/ui/server', () => ({ startUiServer: vi.fn() }));
vi.mock('@/ui/sidecar', () => ({ callLocal: vi.fn(), readUiSidecar: vi.fn() }));
vi.mock('@/platform/spawn', () => ({ spawnProcess: vi.fn(), mergeProcessEnv: () => ({}) }));

const token = 'a'.repeat(64);
const old: UiSidecar = {
  kind: 'console', port: 8443, pid: 1, token, instance: 'old',
  url: `http://127.0.0.1:8443/?token=${token}`, publicOrigin: 'https://first.example',
};
const next = { ...old, pid: 2, instance: 'new' };
const child = Object.assign(new EventEmitter(), { pid: next.pid, send: vi.fn(), unref: vi.fn() });
const release = vi.fn(async () => {});

describe('web console restart', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(acquireHostLock).mockResolvedValue({ release });
    vi.mocked(readUiSidecar).mockResolvedValueOnce(old).mockResolvedValue(next);
    vi.mocked(isAlive).mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValue(true);
    vi.mocked(callLocal).mockImplementation(async (sidecar) => ({
      status: 200, body: { instance: sidecar.instance },
    }));
    child.removeAllListeners();
    vi.mocked(spawnProcess).mockImplementation(() => {
      queueMicrotask(() => child.emit('message', 'console:request-token'));
      return child as unknown as ChildProcess;
    });
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    { publicOrigin: undefined, rotateToken: false, reuse: true },
    { publicOrigin: 'https://first.example:443/', rotateToken: false, reuse: true },
    { publicOrigin: 'https://second.example', rotateToken: false, reuse: false },
    { publicOrigin: undefined, rotateToken: true, reuse: false },
  ])('restarts under one lock with %o', async ({ publicOrigin, rotateToken, reuse }) => {
    const origin = publicOrigin ? new URL(publicOrigin).origin : old.publicOrigin;
    const expected = reuse ? token : 'b'.repeat(64);
    const url = `http://127.0.0.1:8443/?token=${expected}`;
    vi.mocked(readUiSidecar).mockResolvedValue({ ...next, publicOrigin: origin, token: expected, url });
    await restartUi({ publicOrigin, rotateToken });
    expect(acquireHostLock).toHaveBeenCalledOnce();
    expect(vi.mocked(callLocal).mock.calls.map(([s, path]) => [s.instance, path])).toEqual([
      ['old', INTERNAL_ROUTES.health], ['old', INTERNAL_ROUTES.shutdown], ['new', INTERNAL_ROUTES.health],
    ]);
    const spawn = vi.mocked(spawnProcess).mock.calls[0]!;
    expect(spawn[1]?.slice(1)).toEqual([
      'ui', 'serve', '--public-origin', origin, ...(reuse ? ['--inherit-token'] : []),
    ]);
    expect(JSON.stringify(spawn)).not.toContain(token);
    if (reuse) expect(child.send).toHaveBeenCalledWith(token, expect.any(Function));
    else expect(child.send).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(url);
    expect(console.log).toHaveBeenCalledWith(`Network: ${origin}/?token=${expected}`);
    expect(release).toHaveBeenCalledOnce();
  });

  it('skips stopped consoles during a batch restart', async () => {
    vi.mocked(readUiSidecar).mockReset().mockResolvedValue(undefined);
    await restartUi({ onlyIfRunning: true });
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('已跳过'));
    expect(release).toHaveBeenCalledOnce();
  });

  it('prints the new console links only after the batch restart is ready', async () => {
    await restartUi({ onlyIfRunning: true });
    expect(child.send).toHaveBeenCalledWith(token, expect.any(Function));
    expect(vi.mocked(console.log).mock.calls.map(([line]) => line)).toEqual([
      '正在停止 Web 控制台（PID 1）…', '正在启动 Web 控制台，等待就绪…', '✓ Web 控制台已就绪（PID 2）',
      next.url, `Network: https://first.example/?token=${token}`,
    ]);
  });

  it('starts a stopped console', async () => {
    vi.mocked(readUiSidecar).mockReset().mockResolvedValueOnce(undefined).mockResolvedValue(next);
    await restartUi();
    expect(vi.mocked(spawnProcess).mock.calls[0]?.[1]?.slice(1)).toEqual(['ui', 'serve']);
    expect(child.send).not.toHaveBeenCalled();
    expect(callLocal).toHaveBeenCalledOnce();
  });

  it('rejects an invalid origin before stopping the current instance', async () => {
    await expect(restartUi({ publicOrigin: 'http://host' })).rejects.toThrow('--public-origin');
    expect(callLocal).not.toHaveBeenCalled();
  });

  it('does not launch a second console after shutdown fails', async () => {
    vi.mocked(callLocal).mockResolvedValueOnce({ status: 200, body: { instance: old.instance } })
      .mockResolvedValueOnce({ status: 409, body: {} });
    await expect(restartUi()).rejects.toThrow('停止控制台失败');
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('still reuses a healthy console on start', async () => {
    await startUi();
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(old.url);
  });
});
