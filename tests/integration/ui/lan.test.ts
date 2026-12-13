import { describe, expect, it } from 'vitest';

import { request } from 'node:http';

import { sendHtml, sendJson } from '@/ui/http';
import { startLocalServer } from '@/ui/local-server';

const host = '192.168.20.10:8188';
const origin = 'https://' + host;

function status(port: number, path: string, headers: Record<string, string>) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('console requests with a non-loopback Host', () => {
  it('requires a token for the page and API, exact host and origin, and blocks lifecycle routes', async () => {
    const server = await startLocalServer(async (_, res) => sendJson(res, 200, {}), {
      servePage: (res) => sendHtml(res, 'ok'),
    });
    const { token, port } = server;
    const headers = { host };
    const signed = { ...headers, 'x-ui-token': token };
    try {
      expect(await status(port, '/', {})).toBe(200);
      expect(await status(port, '/', headers)).toBe(401);
      expect(await status(port, '/?token=' + token, headers)).toBe(200);
      expect(await status(port, '/api/status', headers)).toBe(401);
      expect(await status(port, '/api/status', signed)).toBe(200);
      expect(await status(port, '/api/status', { ...signed, origin })).toBe(200);
      expect(await status(port, '/api/status', { ...signed, origin: origin + '0' })).toBe(403);
      expect(await status(port, '/api/status', { ...signed, origin, host: '10.0.0.2:8188' })).toBe(403);
      expect(await status(port, '/api/status', { ...signed, origin: 'http://' + host })).toBe(403);
      expect(await status(port, '/api/profiles/startup?profile=test', signed)).toBe(403);
      expect(await status(port, '/api/status', { ...signed, host: 'console.example', origin: 'https://console.example' })).toBe(200);
      expect(await status(port, '/api/status', { ...signed, origin: 'null' })).toBe(403);
      expect(await status(port, '/api/internal/shutdown', signed)).toBe(403);
    } finally {
      await server.close();
    }
  });

  it('does not enable LAN access to profile servers', async () => {
    const server = await startLocalServer(async (_, res) => sendJson(res, 200, {}));
    try {
      expect(await status(server.port, '/api/status', {
        host, origin, 'x-ui-token': server.token,
      })).toBe(403);
    } finally {
      await server.close();
    }
  });
});
