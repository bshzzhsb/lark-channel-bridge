import { selection, validateSelection } from '@/agent/config-service';
import { resolveModelArg } from '@/agent/models';
import type { AgentAdapter } from '@/agent/types';
import {
  type AppPreferences,
  type CotMessagesMode,
  getCotMessages,
  getMaxConcurrentRuns,
  getMessageReplyMode,
  getReplyPlacement,
  getRequireMentionInGroup,
  getRunIdleTimeoutMs,
  getShowToolCalls,
  isReplyPlacement,
  type MessageReplyMode,
  type ReplyPlacement,
} from '@/config/schema';
import { log } from '@/core/logger';

import {
  applyProfileLarkCliIdentity,
  type ExecutionPatch,
  type MutableProfileState,
  savePreferencesConfig,
} from '../config-ops';
import {
  effectiveLarkCliIdentity,
  type LarkCliIdentityPreset,
  type MeetingConfig,
  type ProfileMode,
} from './schema';
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export interface ProfileSettings {
  mode: ProfileMode;
  larkCliIdentity: LarkCliIdentityPreset;
  requireMentionInGroup: boolean;
  nextPreferences: AppPreferences & {
    messageReply: MessageReplyMode;
    dmReplyPlacement: ReplyPlacement;
    groupReplyPlacement: ReplyPlacement;
    showToolCalls: boolean;
    cotMessages: CotMessagesMode;
    maxConcurrentRuns: number;
    runIdleTimeoutMinutes: number;
  };
  nextEffectiveIdentity: LarkCliIdentityPreset;
  previousEffectiveIdentity: LarkCliIdentityPreset;
  identityChanged: boolean;
}

// 两个入口都先合并局部变更并校验模型，再执行有副作用的身份切换和持久化。
export async function prepareSettings(
  state: MutableProfileState,
  fv: Record<string, unknown>,
  agent?: AgentAdapter,
) {
  const agentKind = state.profileConfig.agentKind;

  const mode: ProfileMode =
    fv.mode === 'team' || fv.mode === 'personal' ? fv.mode : state.profileConfig.mode;
  const larkCliIdentity: LarkCliIdentityPreset =
    fv.larkCliIdentity === 'user-default' || fv.larkCliIdentity === 'bot-only'
      ? fv.larkCliIdentity
      : state.profileConfig.larkCli.identityPreset;

  let model = resolveModelArg(agentKind, state.cfg.preferences?.model);
  if (Object.prototype.hasOwnProperty.call(fv, 'model')) {
    if (fv.model !== null && typeof fv.model !== 'string') {
      throw Error('model must be a string or null');
    }
    model = resolveModelArg(agentKind, typeof fv.model === 'string' ? fv.model : undefined);
  }

  const messageReply: MessageReplyMode =
    fv.messageReply === 'markdown' || fv.messageReply === 'text' || fv.messageReply === 'card'
      ? fv.messageReply
      : getMessageReplyMode(state.cfg);
  const dmReplyPlacement: ReplyPlacement = isReplyPlacement(fv.dmReplyPlacement)
    ? fv.dmReplyPlacement
    : getReplyPlacement(state.cfg, 'p2p');
  const groupReplyPlacement: ReplyPlacement = isReplyPlacement(fv.groupReplyPlacement)
    ? fv.groupReplyPlacement
    : getReplyPlacement(state.cfg, 'group');
  const showToolCalls =
    typeof fv.showToolCalls === 'boolean' ? fv.showToolCalls : getShowToolCalls(state.cfg);
  const cotMessages: CotMessagesMode =
    fv.cotMessages === 'brief' || fv.cotMessages === 'detailed' || fv.cotMessages === 'off'
      ? fv.cotMessages
      : getCotMessages(state.cfg);
  const maxConcurrentRuns =
    fv.maxConcurrentRuns === undefined
      ? getMaxConcurrentRuns(state.cfg)
      : clampInt(fv.maxConcurrentRuns, 1, 50, getMaxConcurrentRuns(state.cfg));

  const currentIdleMs = getRunIdleTimeoutMs(state.cfg);
  const currentIdleMinutes = currentIdleMs ? Math.round(currentIdleMs / 60_000) : 0;
  let runIdleTimeoutMinutes: number;
  if (fv.runIdleTimeoutMinutes === undefined) {
    runIdleTimeoutMinutes = currentIdleMinutes;
  } else {
    const n = Number(fv.runIdleTimeoutMinutes);
    runIdleTimeoutMinutes =
      !Number.isFinite(n) || n < 0
        ? currentIdleMinutes
        : n === 0
          ? 0
          : clampInt(n, 1, 120, currentIdleMinutes);
  }

  const requireMentionInGroup =
    typeof fv.requireMentionInGroup === 'boolean'
      ? fv.requireMentionInGroup
      : getRequireMentionInGroup(state.cfg);

  const nextEffectiveIdentity: LarkCliIdentityPreset = mode === 'team' ? 'bot-only' : larkCliIdentity;
  const previousEffectiveIdentity = effectiveLarkCliIdentity(state.profileConfig);

  const settings: ProfileSettings = {
    mode,

    larkCliIdentity,
    requireMentionInGroup,
    nextEffectiveIdentity,
    previousEffectiveIdentity,
    identityChanged: nextEffectiveIdentity !== previousEffectiveIdentity,
    nextPreferences: {
      ...(state.cfg.preferences ?? {}),
      model,
      ...selection(state, model, fv.reasoningEffort, fv.agentOptions),
      messageReply,
      dmReplyPlacement,
      groupReplyPlacement,
      messageReplyMigrated: true,
      showToolCalls,
      cotMessages,
      maxConcurrentRuns,
      runIdleTimeoutMinutes,
    },
  };
  await validateSelection(state, settings.nextPreferences, agent);
  return settings;
}

export class SettingsApplyError extends Error {
  constructor(
    readonly step: 'config.save' | 'config.lark-cli-policy',
    readonly rollback: 'none' | 'failed' | 'restored',
    cause: unknown,
  ) {
    super(step === 'config.lark-cli-policy' ? 'lark-cli 身份策略未生效' : '保存失败：' + String(cause), {
      cause,
    });
  }
}

export async function applySettings(
  state: MutableProfileState,
  settings: ProfileSettings,
  live: boolean,
  meeting?: MeetingConfig,
  execution?: ExecutionPatch,
) {
  const {
    mode,
    nextPreferences,
    requireMentionInGroup,
    larkCliIdentity,
    previousEffectiveIdentity,
    nextEffectiveIdentity,
  } = settings;
  // 离线配置只写磁盘，身份策略在机器人下次启动时生效。
  const switchIdentity = live && settings.identityChanged;
  let step: SettingsApplyError['step'] = switchIdentity ? 'config.lark-cli-policy' : 'config.save';

  try {
    // CLI 切换失败时也可能已写入部分配置，需要恢复原身份。
    if (switchIdentity && !(await applyProfileLarkCliIdentity(state, nextEffectiveIdentity)))
      throw Error('lark-cli 身份策略未生效');

    step = 'config.save';
    await savePreferencesConfig(
      state,
      nextPreferences,
      requireMentionInGroup,
      larkCliIdentity,
      mode,
      meeting,
      execution,
    );
  } catch (error) {
    let rollback: SettingsApplyError['rollback'] = 'none';
    if (switchIdentity) {
      const restored = await applyProfileLarkCliIdentity(state, previousEffectiveIdentity).catch(
        () => false,
      );
      rollback = restored ? 'restored' : 'failed';
      if (!restored) log.warn('config-ops', 'identity-rollback-failed', { profile: state.profile });
    }
    throw new SettingsApplyError(step, rollback, error);
  }
}
