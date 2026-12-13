import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

import { log } from '@/core/logger';
import { writeFileAtomic } from '@/platform/atomic-write';

import { resolvePublicOrigin } from './console-binding';
import { UI_HOST } from './local-server';
import type { UiServerHandle } from './types';

export interface UiSidecar {
  url: string;
  token: string;
  port: number;
  pid: number;
  kind: 'console' | 'profile';
  instance: string;
  serviceId?: string;
  publicOrigin?: string;
}

export async function writeUiSidecar(
  uiFile: string,
  handle: Pick<UiServerHandle, 'url' | 'token' | 'port'>,
  identity: Pick<UiSidecar, 'kind' | 'instance' | 'serviceId' | 'publicOrigin'>,
): Promise<void> {
  const record: UiSidecar = { ...handle, ...identity, pid: process.pid };
  await mkdir(dirname(uiFile), { recursive: true });
  await writeFileAtomic(uiFile, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
}

export async function readUiSidecar(uiFile: string): Promise<UiSidecar | undefined> {
  try {
    const data = JSON.parse(await readFile(uiFile, 'utf8')) as UiSidecar;
    if (typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) return undefined;
    if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535) return undefined;
    if (!Number.isSafeInteger(data.pid) || data.pid < 1) return undefined;
    if (data.kind !== 'console' && data.kind !== 'profile') return undefined;
    if (typeof data.instance !== 'string' || !data.instance) return undefined;
    if (data.publicOrigin !== undefined &&
        (data.kind !== 'console' || resolvePublicOrigin(data.publicOrigin) !== data.publicOrigin)) return undefined;
    return { ...data, url: `http://${UI_HOST}:${data.port}/?token=${data.token}` };
  } catch {
    return undefined;
  }
}

export async function removeUiSidecar(uiFile: string): Promise<void> {
  await rm(uiFile, { force: true }).catch((err) =>
    log.warn('ui', 'sidecar-remove-failed', { err: String(err) }),
  );
}

/** Connect only to a verified sidecar's loopback port. Never follow redirects. */
export async function callLocal(
  sidecar: UiSidecar,
  path: string,
  method = 'GET',
  body?: unknown,
  timeoutMs = 30_000,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`http://${UI_HOST}:${sidecar.port}${path}`, {
    method,
    headers: {
      'x-ui-token': sidecar.token,
      'x-ui-instance': sidecar.instance,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: response.status, body: await response.json() as unknown };
}
