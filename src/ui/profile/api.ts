import type { LarkChannel } from '@larksuite/channel';

import { discoverAgent } from '@/agent/config-service';
import type { Controls } from '@/commands';
import { resolveAppPaths } from '@/config/app-paths';
import { loadRootConfig, readActiveProfile } from '@/config/profile/store';

import {
  applyConfig,
  applyConfigToDisk,
  buildConfigView,
  listChats,
  meetingJoin,
  meetingLeave,
  meetingPreflight,
  meetingsView,
  mutateAccess,
  userChatsView,
} from '../api';
import { HttpError } from '../http';
import { loadProfileState } from './state';

const PROFILE_ROUTES = [
  'GET /api/agent/capabilities',
  'GET /api/agent/models',
  'GET /api/agent/options',
  'GET /api/config',
  'POST /api/config',
  'POST /api/access',
  'GET /api/chats',
  'GET /api/user-chats',
  'GET /api/meetings',
  'GET /api/meetings/preflight',
  'POST /api/meetings/join',
  'POST /api/meetings/leave',
] as const;

type ProfileRoute = (typeof PROFILE_ROUTES)[number];

export function profileRoute(method: string, path: string): ProfileRoute | undefined {
  return PROFILE_ROUTES.find((route) => route === `${method} ${path}`);
}

export async function uiProfile(rootDir?: string, requested?: unknown): Promise<string> {
  const root = await loadRootConfig(resolveAppPaths({ rootDir }).configFile);
  const profile = requested ?? (await readActiveProfile(rootDir)) ?? root?.activeProfile;
  if (typeof profile !== 'string' || !profile) throw new HttpError(400, 'profile is required');
  if (!root || !Object.hasOwn(root.profiles, profile))
    throw new HttpError(404, `profile not found: ${profile}`);
  return profile;
}

export function profileFromRequest(url: URL, body: { profile?: unknown }): unknown {
  return url.searchParams.get('profile') ?? body?.profile;
}

export async function runProfileRoute(
  route: ProfileRoute,
  profile: string,
  rootDir: string | undefined,
  url: URL,
  body: unknown,
  controls?: Controls,
  channel?: LarkChannel,
): Promise<unknown> {
  switch (route) {
    case 'GET /api/agent/capabilities':
    case 'GET /api/agent/models':
    case 'GET /api/agent/options': {
      const state = controls ?? (await loadProfileState(profile, rootDir));

      // 候选模型只用于查询可选档位，保存时才修改机器人配置。
      const model = url.searchParams.get('model')?.trim() || undefined;
      try {
        const data = await discoverAgent(state, model, url.searchParams.get('refresh') === '1');
        return {
          ...data,
          modelSelection: !!data.models.length,
          reasoningEffort: data.models.some((m) => m.reasoningEfforts?.length),
          toolApproval: true,
          tokenUsage: data.protocol !== 'acp',
        };
      } catch (e) {
        throw new HttpError(503, String(e));
      }
    }
    case 'GET /api/config':
      return buildConfigView(controls ?? (await loadProfileState(profile, rootDir)), Boolean(controls));
    case 'POST /api/config':
      return controls
        ? applyConfig(controls, body)
        : applyConfigToDisk(await loadProfileState(profile, rootDir), body);
    case 'POST /api/access':
      return mutateAccess(controls ?? (await loadProfileState(profile, rootDir)), body);
    case 'GET /api/chats':
      return listChats(channel);
    case 'GET /api/user-chats':
      return userChatsView(profile, rootDir, channel, {
        query: url.searchParams.get('query') ?? undefined,
        pageToken: url.searchParams.get('pageToken') ?? undefined,
      });
    case 'GET /api/meetings': {
      const state = controls ?? (await loadProfileState(profile, rootDir));
      return meetingsView(controls?.meeting, state.profileConfig.meeting.enabled);
    }
    case 'GET /api/meetings/preflight':
      return meetingPreflight(profile, rootDir, controls?.botOwnerId);
    case 'POST /api/meetings/join':
      return meetingJoin(controls?.meeting, body);
    case 'POST /api/meetings/leave':
      return meetingLeave(controls?.meeting, body);
  }
}
