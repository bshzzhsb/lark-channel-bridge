import type { LarkChannel } from '@larksuite/channel';

import type { Controls } from '@/commands';
import type { AppPaths } from '@/config/app-paths';
import { SERVICE_ID_ENV, serviceProfileId } from '@/daemon/paths';

import { HttpError, readJsonBody, sendJson } from '../http';
import { INTERNAL_ROUTES } from '../internal-routes';
import { startLocalServer } from '../local-server';
import { readUiSidecar, removeUiSidecar, writeUiSidecar } from '../sidecar';
import type { UiServerHandle } from '../types';
import { profileRoute, runProfileRoute } from './api';

export async function startProfileServer(
  paths: AppPaths,
  initial: Controls,
  controlsFor: () => Controls | undefined,
  channelFor: () => LarkChannel | undefined,
  stop: () => void,
): Promise<UiServerHandle> {
  const instance = initial.processId;
  const serviceId = serviceProfileId(paths.profile);
  const server = await startLocalServer(async (req, res, url) => {
    const controls = controlsFor();
    if (req.headers['x-ui-instance'] !== instance || controls?.processId !== instance) {
      throw new HttpError(409, 'profile runtime changed');
    }
    if (req.method === 'POST' && url.pathname === INTERNAL_ROUTES.shutdown) {
      res.once('finish', stop);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === INTERNAL_ROUTES.health) {
      sendJson(res, 200, { instance });
      return;
    }
    const route = profileRoute(req.method ?? 'GET', url.pathname);
    if (!route || url.searchParams.get('profile') !== paths.profile)
      throw new HttpError(404, 'not found');
    const body = req.method === 'POST' ? await readJsonBody(req) : undefined;
    sendJson(
      res,
      200,
      await runProfileRoute(route, paths.profile, paths.rootDir, url, body, controls, channelFor()),
    );
  });
  try {
    await writeUiSidecar(paths.uiFile, server, {
      kind: 'profile',
      instance,
      ...(process.env[SERVICE_ID_ENV] === serviceId ? { serviceId } : {}),
    });
  } catch (err) {
    await server.close();
    throw err;
  }
  return {
    ...server,
    async close() {
      if ((await readUiSidecar(paths.uiFile))?.token === server.token) {
        await removeUiSidecar(paths.uiFile);
      }
      await server.close();
    },
  };
}
