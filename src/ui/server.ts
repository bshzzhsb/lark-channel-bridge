import type { IncomingMessage, ServerResponse } from 'node:http';

import { resolveAppPaths } from '@/config/app-paths';
import { readActiveProfile } from '@/config/profile/store';
import { log } from '@/core/logger';

import { addBotToChatView, userAuthStatus, userLoginComplete, userLoginStart } from './api';
import { activateProfile, listBots, listProfiles } from './fleet';
import consoleHtml from './generated/index.html';
import { HttpError, readJsonBody, sendHtml, sendJson } from './http';
import { INTERNAL_ROUTES } from './internal-routes';
import { startLocalServer } from './local-server';
import { readLogs } from './monitor/logs';
import { readStats } from './monitor/stats';
import { onboardCreate, onboardState, onboardValidate } from './onboard';
import { profileFromRequest, profileRoute, runProfileRoute, uiProfile } from './profile/api';
import { ProfileProcesses } from './profile/processes';
import { saveStartup, startupView } from './profile/startup';
import { finishQrRegistration, qrStatus, startQrRegistration } from './qr-register';
import type { UiServerDeps, UiServerHandle } from './types';

/** Start the local console. Profile runtimes are owned by separate processes. */
export async function startUiServer(deps: UiServerDeps): Promise<UiServerHandle> {
  const processes = deps.processes ?? new ProfileProcesses(deps.rootDir);
  const server = await startLocalServer(
    (req, res, url) => route(req, res, deps, processes, url),
    {
      port: deps.port,
      inheritedToken: deps.consoleLifecycle?.inheritedToken,
      publicOrigin: deps.publicOrigin,
      servePage: (res) => sendHtml(res, consoleHtml),
    },
  );
  log.info('ui', 'listening', { port: server.port });
  return server;
}

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  deps: UiServerDeps,
  processes: ProfileProcesses,
  url: URL,
): Promise<void> {
  const path = url.pathname;
  const method = req.method ?? 'GET';
  const g = method === 'GET';
  const p = method === 'POST';
  const { rootDir, consoleLifecycle } = deps;

  if (consoleLifecycle && req.headers['x-ui-instance'] === consoleLifecycle.instance) {
    if (path === INTERNAL_ROUTES.health && g) {
      sendJson(res, 200, { instance: consoleLifecycle.instance });
      return;
    }
    if (path === INTERNAL_ROUTES.shutdown && p) {
      res.once('finish', consoleLifecycle.stop);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (path === '/api/status' && g) {
    sendJson(res, 200, {
      hosted: true,
      version: deps.version,
      activeProfile: await readActiveProfile(rootDir),
      online: (await processes.list()).length,
    });
    return;
  }
  if (path === '/api/bots' && g) {
    sendJson(res, 200, { bots: listBots(await processes.list(), Date.now()) });
    return;
  }
  if (path === '/api/profiles' && g) {
    sendJson(res, 200, { profiles: await listProfiles(await processes.list(), rootDir) });
    return;
  }
  if (path === '/api/profiles/restart-all' && p) {
    sendJson(res, 200, { results: await processes.restartAll() });
    return;
  }
  if (
    (path === '/api/profiles/start' ||
      path === '/api/profiles/stop' ||
      path === '/api/profiles/restart') &&
    p
  ) {
    const body = (await readJsonBody(req)) as { profile?: unknown };
    if (typeof body?.profile !== 'string' || !body.profile) throw new HttpError(400, 'profile is required');
    const profile = await uiProfile(rootDir, body.profile);
    try {
      if (path === '/api/profiles/start') await processes.start(profile);
      else if (path === '/api/profiles/stop') await processes.stop(profile);
      else await processes.restart(profile);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(500, err instanceof Error ? err.message : String(err));
    }
    sendJson(res, 200, { ok: true, profile });
    return;
  }
  // 可执行路径与密钥提供方可改变本机启动命令，仅允许本机控制台维护。
  if (path === '/api/profiles/startup' && (g || p)) {
    if (req.headers['x-forwarded-proto'] !== undefined) throw new HttpError(403, '请在本机控制台修改启动设置');
    const profile = await uiProfile(rootDir, url.searchParams.get('profile'));
    if (g) {
      sendJson(res, 200, await startupView(profile, rootDir));
      return;
    }
    if (await processes.find(profile)) throw new HttpError(409, '请先停止该 Profile');
    const body = await readJsonBody(req);
    sendJson(res, 200, await processes.editOffline(profile, () => saveStartup(profile, body, rootDir)));
    return;
  }
  if (path === '/api/profiles/activate' && p) {
    const body = (await readJsonBody(req)) as { profile?: string };
    if (!body?.profile) throw new HttpError(400, 'profile is required');
    sendJson(res, 200, await activateProfile(body.profile, rootDir));
    return;
  }
  if (path === '/api/profiles/validate' && p) {
    sendJson(res, 200, await onboardValidate(await readJsonBody(req)));
    return;
  }
  if (path === '/api/profiles/qr/start' && p) {
    sendJson(res, 200, await startQrRegistration(rootDir));
    return;
  }
  if (path === '/api/profiles/qr/status' && g) {
    const sessionId = url.searchParams.get('sessionId');
    if (!sessionId) throw new HttpError(400, 'sessionId is required');
    sendJson(res, 200, qrStatus(sessionId));
    return;
  }
  if (path === '/api/profiles/qr/finish' && p) {
    sendJson(res, 200, await finishQrRegistration(await readJsonBody(req), rootDir));
    return;
  }
  if (path === '/api/profiles' && p) {
    sendJson(res, 200, await onboardCreate(await readJsonBody(req), rootDir));
    return;
  }
  if (path === '/api/onboard/state' && g) {
    sendJson(res, 200, await onboardState(rootDir));
    return;
  }

  // 控制台直接读取已校验 Profile 的本地日志，离线和旧版本的机器人也可查看。
  if (g && (path === '/api/logs' || path === '/api/stats')) {
    const profile = await uiProfile(rootDir, url.searchParams.get('profile'));
    const { logsDir } = resolveAppPaths({ rootDir, profile });
    const data = path === '/api/logs'
      ? await readLogs(logsDir, url.searchParams)
      : await readStats(logsDir, url.searchParams.get('period') ?? '24h');
    sendJson(res, 200, data);
    return;
  }

  const liveRoute = profileRoute(method, path);
  if (liveRoute) {
    const body = p ? await readJsonBody(req) : undefined;
    const profile = await uiProfile(rootDir, profileFromRequest(url, body as { profile?: unknown }));
    const entry = await processes.find(profile);
    if (entry) {
      const params = new URLSearchParams({ profile });

      // 在线机器人由独立进程处理请求，需一并转发候选模型和刷新标志。
      for (const key of ['query', 'pageToken', 'model', 'refresh']) {
        const value = url.searchParams.get(key);
        if (value !== null) params.set(key, value);
      }
      const response = await processes.request(entry, `${path}?${params}`, method, body);
      sendJson(res, response.status, response.body);
      return;
    }
    const run = () => runProfileRoute(liveRoute, profile, rootDir, url, body);
    const configWrite = liveRoute === 'POST /api/config' || liveRoute === 'POST /api/access';
    sendJson(res, 200, configWrite ? await processes.editOffline(profile, run) : await run());
    return;
  }

  if (path === '/api/auth/status' && g) {
    const profile = await uiProfile(rootDir, url.searchParams.get('profile'));
    sendJson(res, 200, await userAuthStatus(profile, rootDir));
    return;
  }
  if (path === '/api/auth/login/start' && p) {
    const body = (await readJsonBody(req)) as { profile?: string; scopes?: unknown };
    const profile = await uiProfile(rootDir, body?.profile);
    const scopes = Array.isArray(body?.scopes)
      ? body.scopes.filter((s): s is string => typeof s === 'string')
      : undefined;
    sendJson(res, 200, await userLoginStart(profile, rootDir, scopes));
    return;
  }
  if (path === '/api/auth/login/complete' && p) {
    const body = (await readJsonBody(req)) as { profile?: string; deviceCode?: string };
    const profile = await uiProfile(rootDir, body?.profile);
    sendJson(res, 200, await userLoginComplete(profile, rootDir, body));
    return;
  }
  if (path === '/api/chats/add-bot' && p) {
    const body = (await readJsonBody(req)) as { profile?: string; chatId?: string };
    const profile = await uiProfile(rootDir, body?.profile);
    sendJson(res, 200, await addBotToChatView(profile, rootDir, body));
    return;
  }

  throw new HttpError(404, 'not found');
}
