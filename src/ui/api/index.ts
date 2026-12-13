import { resolveModelArg } from '@/agent/models';
import { type MutableProfileState } from '@/config/config-ops';
import { type MeetingConfig } from '@/config/profile/schema';
import { applySettings, clampInt, prepareSettings } from '@/config/profile/settings';
import {
  getAgentStopGraceMs,
  getCotMessages,
  getMaxConcurrentRuns,
  getMessageReplyMode,
  getReplyPlacement,
  getRequireMentionInGroup,
  getRunIdleTimeoutMs,
  getShowToolCalls,
} from '@/config/schema';
import { log } from '@/core/logger';

import { HttpError } from '../http';
import type { UiRuntime } from '../types';
import { parseExecution } from './execution';
import { asRecord } from './input';
import type { ConfigView } from './types';

export type { ConfigView } from './types';

export { mutateAccess, listChats } from './access';
export { type MeetingsView, meetingsView, meetingPreflight, meetingJoin, meetingLeave } from './meeting';
export {
  userAuthStatus,
  userLoginStart,
  userLoginComplete,
  type UserChatView,
  userChatsView,
  addBotToChatView,
} from './user';

export function buildConfigView(state: MutableProfileState, live = false): ConfigView {
  const agentKind = state.profileConfig.agentKind;
  const ms = getRunIdleTimeoutMs(state.cfg);
  return {
    profile: state.profile,
    agentKind,
    workspace: state.profileConfig.workspaces.default ?? '',
    permissions: state.profileConfig.permissions,
    attachments: state.profileConfig.attachments,
    agentStopGraceMs: getAgentStopGraceMs(state.cfg),
    mode: state.profileConfig.mode,
    reasoningEffort: state.cfg.preferences?.reasoningEffort,
    agentOptions: state.cfg.preferences?.agentOptions,
    model: resolveModelArg(agentKind, state.cfg.preferences?.model) ?? '',
    messageReply: getMessageReplyMode(state.cfg),
    dmReplyPlacement: getReplyPlacement(state.cfg, 'p2p'),
    groupReplyPlacement: getReplyPlacement(state.cfg, 'group'),
    showToolCalls: getShowToolCalls(state.cfg),
    cotMessages: getCotMessages(state.cfg),
    maxConcurrentRuns: getMaxConcurrentRuns(state.cfg),
    runIdleTimeoutMinutes: ms ? Math.round(ms / 60_000) : 0,
    requireMentionInGroup: getRequireMentionInGroup(state.cfg),
    larkCliIdentity: state.profileConfig.larkCli.identityPreset,
    meeting: state.profileConfig.meeting,
    access: {
      allowedUsers: state.profileConfig.access.allowedUsers,
      allowedChats: state.profileConfig.access.allowedChats,
      admins: state.profileConfig.access.admins,
      chatRequireMention: state.profileConfig.access.chatRequireMention ?? {},
    },
    live,
  };
}

/**
 * Parse the in-meeting agent section. Unspecified fields keep their current
 * value; numbers are clamped to the same bounds the schema normalizer uses.
 */
function parseMeetingBody(body: unknown, current: MeetingConfig): MeetingConfig {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return current;
  const fv = body as Record<string, unknown>;
  const t = (fv.transcript && typeof fv.transcript === 'object' ? fv.transcript : {}) as Record<
    string,
    unknown
  >;
  const trigger =
    typeof fv.trigger === 'string' && fv.trigger.trim() ? fv.trigger.trim() : current.trigger;
  return {
    enabled: typeof fv.enabled === 'boolean' ? fv.enabled : current.enabled,
    autoJoinOnInvite:
      typeof fv.autoJoinOnInvite === 'boolean' ? fv.autoJoinOnInvite : current.autoJoinOnInvite,
    transcript: {
      keep:
        t.keep === undefined
          ? current.transcript.keep
          : clampInt(t.keep, 10, 2000, current.transcript.keep),
      stabilizeMs:
        t.stabilizeMs === undefined
          ? current.transcript.stabilizeMs
          : clampInt(t.stabilizeMs, 0, 30_000, current.transcript.stabilizeMs),
    },
    respondIn:
      fv.respondIn === 'meeting' || fv.respondIn === 'im' || fv.respondIn === 'both'
        ? fv.respondIn
        : current.respondIn,
    trigger,
    pollIntervalMs:
      fv.pollIntervalMs === undefined
        ? current.pollIntervalMs
        : clampInt(fv.pollIntervalMs, 1000, 60_000, current.pollIntervalMs),
    summaryOnEnd: typeof fv.summaryOnEnd === 'boolean' ? fv.summaryOnEnd : current.summaryOnEnd,
    summaryTarget:
      fv.summaryTarget === 'origin' || fv.summaryTarget === 'owner'
        ? fv.summaryTarget
        : current.summaryTarget,
  };
}

async function saveConfigView(
  state: MutableProfileState,
  body: unknown,
  live: boolean,
): Promise<ConfigView> {
  const input = asRecord(body);
  const meeting = parseMeetingBody(input.meeting, state.profileConfig.meeting);
  const settings = await prepareSettings(state, input).catch((error) => {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  });

  const execution = await parseExecution(input, state.profileConfig, settings.nextPreferences);
  try {
    await applySettings(state, settings, live, meeting, execution);
  } catch (err) {
    throw new HttpError(500, err instanceof Error ? err.message : String(err));
  }

  log.info('ui', 'config-saved', { profile: state.profile, mode: settings.mode, live });
  return buildConfigView(state, live);
}

export function applyConfig(rt: UiRuntime, body: unknown) {
  return saveConfigView(rt, body, true);
}

export function applyConfigToDisk(state: MutableProfileState, body: unknown) {
  return saveConfigView(state, body, false);
}
