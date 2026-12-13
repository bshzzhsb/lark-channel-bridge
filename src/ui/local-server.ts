import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { log } from '@/core/logger';

import { checkToken, HttpError, isLocalRequest, isUiToken, sendJson } from './http';
import type { UiServerHandle } from './types';

export const UI_HOST = '127.0.0.1';

export async function startLocalServer(
  route: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>,
  options: {
    port?: number;
    publicOrigin?: string;
    inheritedToken?: string;
    servePage?: (res: ServerResponse) => void;
  } = {},
): Promise<UiServerHandle> {
  const token = options.inheritedToken ?? randomBytes(32).toString('hex');
  if (!isUiToken(token)) throw new Error('控制台令牌格式无效');
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${UI_HOST}`);
      const local = isLocalRequest(req) && req.headers['x-forwarded-proto'] === undefined;
      if (!local) {
        // 外部代理需保留原始 Host。只接受对应 HTTPS 同源请求，内部生命周期接口仅供本机调用。
        const origin = `https://${req.headers.host}`;
        if (options.publicOrigin !== origin || req.headers['x-forwarded-proto'] !== 'https' ||
            (req.headers.origin !== undefined && req.headers.origin !== origin) ||
            url.pathname.startsWith('/api/internal/')) throw new HttpError(403, 'forbidden');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
      }
      if ((!local || url.pathname.startsWith('/api/')) && !checkToken(req, url, token)) {
        throw new HttpError(401, 'unauthorized');
      }
      if (options.servePage && (url.pathname === '/' || url.pathname === '/index.html')) {
        options.servePage(res);
        return;
      }
      if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'not found');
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
