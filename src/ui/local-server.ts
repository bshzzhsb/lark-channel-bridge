import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { log } from '@/core/logger';

import { checkToken, HttpError, isLocalRequest, sendJson } from './http';
import type { UiServerHandle } from './types';

export const UI_HOST = '127.0.0.1';

export async function startLocalServer(
  route: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>,
  options: { port?: number; servePage?: (res: ServerResponse) => void } = {},
): Promise<UiServerHandle> {
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    try {
      if (!isLocalRequest(req)) throw new HttpError(403, 'forbidden');
      const url = new URL(req.url ?? '/', `http://${UI_HOST}`);
      if (options.servePage && (url.pathname === '/' || url.pathname === '/index.html')) {
        options.servePage(res);
        return;
      }
      if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'not found');
      if (!checkToken(req, url, token)) throw new HttpError(401, 'unauthorized');
      await route(req, res, url);
    } catch (err) {
      if (res.headersSent) {
        res.end();
      } else if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        log.warn('ui', 'request-failed', { err: String(err) });
        sendJson(res, 500, { error: 'internal error' });
      }
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, UI_HOST, () => resolve((server.address() as AddressInfo).port));
  });

  let closing: Promise<void> | undefined;
  return {
    url: `http://${UI_HOST}:${port}/?token=${token}`,
    token,
    port,
    close: () => closing ??= new Promise<void>((resolve) => {
      const timer = setTimeout(() => server.closeAllConnections(), 5000);
      timer.unref();
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    }),
  };
}
