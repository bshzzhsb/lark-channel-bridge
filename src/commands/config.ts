import { discoverAgent } from '@/agent/config-service';
import { normalizeModelSelection, resolveModelArg } from '@/agent/models';
import { fetchKnownChats } from '@/bot/lark-info';
import {
  configCancelledCard,
  configFailedCard,
  configFormCard,
  configSavedCard,
} from '@/card/config';
import { sendManagedCard, updateManagedCard } from '@/card/managed';
import { profileAppPaths } from '@/config/config-ops';
import {
  applySettings,
  prepareSettings,
  type ProfileSettings,
  SettingsApplyError,
} from '@/config/profile/settings';
import {
  getCotMessages,
  getMaxConcurrentRuns,
  getMessageReplyMode,
  getReplyPlacement,
  getRequireMentionInGroup,
  getRunIdleTimeoutMs,
  getShowToolCalls,
} from '@/config/schema';
import { log, reportMetric } from '@/core/logger';
import { isAlive } from '@/runtime/registry';
import { readUiSidecar } from '@/ui/sidecar';

import { promptGroupMsgScopeIfMissing } from './group-scope';
import {
  commandReplyOptions,
  FORM_SETTLE_MS,
  recallMessage,
  reply,
  showResultCardInPlace,
  waitForFormUnlock,
} from './reply';
import type { CommandContext } from './types';
// ────────────── /config — preferences form ──────────────

export async function handleConfig(args: string, ctx: CommandContext): Promise<void> {
  const sub = args.trim().split(/\s+/)[0] ?? '';
  switch (sub) {
    case 'refresh':
      if (!ctx.fromCardAction) return showConfigForm(ctx, true);
      // CardKit locks submitted forms until the callback returns.
      setTimeout(() => {
        void showConfigForm(ctx, true).catch((err) =>
          log.fail('command', err, { step: 'config.refresh' }),
        );
      }, FORM_SETTLE_MS);
      return;
    case '':
      return showConfigForm(ctx);
    case 'submit':
      return submitConfig(ctx);
    case 'cancel':
      return cancelConfig(ctx);
    default:
      await reply(ctx, '用法:`/config`');
  }
}

async function showConfigForm(ctx: CommandContext, refresh = false): Promise<void> {
  const draft = ctx.formValue ?? {};
  const stored = ctx.controls.cfg.preferences;
  const selected = selectedModel(draft) ?? stored?.model;
  const model = resolveModelArg(ctx.controls.profileConfig.agentKind, selected);

  // 模型查询失败时仍展示其他设置，并保留手动输入模型的入口。
  let discoveryError: string | undefined;
  const discovery = ctx.agent.discover
    ? await discoverAgent(ctx.controls, model, refresh, ctx.agent).catch((e) => {
        discoveryError = String(e);
        return undefined;
      })
    : undefined;

  await Promise.all([
    ctx.controls.refreshOwner(ctx.channel).catch(() => {}),
    fetchKnownChats(ctx.channel)
      .then((chats) => {
        if (chats.length > 0) ctx.controls.knownChats = chats;
      })
      .catch(() => {}),
  ]);

  const ms = getRunIdleTimeoutMs(ctx.controls.cfg);
  const access = ctx.controls.profileConfig.access;
  // Advertise the standalone web console while its process is running.
  const sidecar = await readUiSidecar(profileAppPaths(ctx.controls).hostUiFile).catch(() => undefined);
  const consoleUrl = sidecar?.kind === 'console' && isAlive(sidecar.pid) ? sidecar.url : undefined;
  const card = configFormCard({
    agentKind: ctx.controls.profileConfig.agentKind,
    mode: ctx.controls.profileConfig.mode,
    model: model ?? 'default',
    discovery,
    discoveryError,
    reasoningEffort: model === stored?.model ? stored?.reasoningEffort : undefined,
    speed: model === stored?.model ? stored?.agentOptions?.speed : undefined,
    messageReply: getMessageReplyMode(ctx.controls.cfg),
    dmReplyPlacement: getReplyPlacement(ctx.controls.cfg, 'p2p'),
    groupReplyPlacement: getReplyPlacement(ctx.controls.cfg, 'group'),
    showToolCalls: getShowToolCalls(ctx.controls.cfg),
    cotMessages: getCotMessages(ctx.controls.cfg),
    maxConcurrentRuns: getMaxConcurrentRuns(ctx.controls.cfg),
    runIdleTimeoutMinutes: ms ? Math.round(ms / 60_000) : 0,
    requireMentionInGroup: getRequireMentionInGroup(ctx.controls.cfg),
    larkCliIdentity: ctx.controls.profileConfig.larkCli.identityPreset,
    allowedUsers: access.allowedUsers,
    allowedChats: access.allowedChats,
    admins: access.admins,
    knownChats: ctx.controls.knownChats ?? [],
    ...(consoleUrl ? { consoleUrl } : {}),
  });

  // 只重建模型相关字段，其他控件沿用管理员尚未提交的草稿。
  if (refresh && ctx.fromCardAction) {
    const preserve = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      const field = value as Record<string, unknown>;
      const name = String(field.name);
      if (
        typeof draft[name] === 'string' &&
        !['model', 'custom_model', 'reasoning_effort', 'speed'].includes(name)
      ) {
        if (field.tag === 'input') field.default_value = draft[name];
        if (field.tag === 'select_static') field.initial_option = draft[name];
      }
      Object.values(field).forEach(preserve);
    };

    preserve(card);
    await updateManagedCard(ctx.channel, ctx.msg.messageId, card);
    return;
  }
  if (ctx.fromCardAction) await recallMessage(ctx, ctx.msg.messageId);
  await sendManagedCard(ctx.channel, ctx.msg.chatId, card, commandReplyOptions(ctx));
}

async function cancelConfig(ctx: CommandContext): Promise<void> {
  if (ctx.fromCardAction) {
    const formMsgId = ctx.msg.messageId;
    void (async () => {
      await new Promise((r) => setTimeout(r, FORM_SETTLE_MS));
      await showResultCardInPlace(ctx, formMsgId, configCancelledCard());
    })();
  }
}

// 刷新和提交使用同一优先级，忽略只包含空白的自定义输入。
function selectedModel(fv: Record<string, unknown>) {
  const custom = typeof fv.custom_model === 'string' ? fv.custom_model.trim() : '';
  return custom || (typeof fv.model === 'string' ? fv.model.trim() : undefined);
}

// 在表单入口把飞书字符串字段转换成与 Web 一致的配置结构。
function cardSettings(fv: Record<string, unknown>) {
  const text = (key: string) => String(fv[key] ?? '').trim();
  const speed = fv.speed;
  const mention = text('require_mention_in_group');
  const max = Number(text('max_concurrent_runs'));
  return {
    model: selectedModel(fv) ?? '',
    reasoningEffort: fv.reasoning_effort,
    agentOptions: speed === undefined ? undefined : speed === 'default' ? {} : { speed },
    mode: text('deploy_mode'),
    larkCliIdentity: text('lark_cli_identity'),
    messageReply: text('message_reply'),
    dmReplyPlacement: text('dm_reply_placement'),
    groupReplyPlacement: text('group_reply_placement'),
    showToolCalls: text('show_tool_calls') !== 'hide',
    cotMessages: text('cot_messages') === 'on' ? 'detailed' : text('cot_messages'),
    maxConcurrentRuns: max >= 1 ? max : undefined,
    runIdleTimeoutMinutes: text('run_idle_timeout_minutes') || undefined,
    requireMentionInGroup: mention === 'yes' ? true : mention === 'no' ? false : undefined,
  };
}

async function submitConfig(ctx: CommandContext): Promise<void> {
  const fv = ctx.formValue ?? {};
  const agentKind = ctx.controls.profileConfig.agentKind;
  let settings: ProfileSettings;
  try {
    settings = await prepareSettings(ctx.controls, cardSettings(fv), ctx.agent);
  } catch (e) {
    await reply(ctx, String(e));
    return;
  }

  const { mode, larkCliIdentity, requireMentionInGroup, nextPreferences } = settings;
  const {
    model,
    messageReply,
    dmReplyPlacement,
    groupReplyPlacement,
    showToolCalls,
    cotMessages,
    maxConcurrentRuns,
    runIdleTimeoutMinutes,
  } = nextPreferences;
  const formMsgId = ctx.msg.messageId;
  const access = ctx.controls.profileConfig.access;

  // Detach: same reason as account submit — Lark's client locks the form
  // while the cardAction handler is running. Wait out FORM_SETTLE_MS *after*
  // returning so the in-place card update sticks.
  void (async () => {
    const waitForSettle = waitForFormUnlock();

    try {
      await applySettings(ctx.controls, settings, true);
    } catch (err) {
      const failureStep = err instanceof SettingsApplyError ? err.step : 'config.save';
      const rollback = err instanceof SettingsApplyError ? err.rollback : 'none';
      log.fail('command', err, { step: failureStep });
      reportMetric('command_fail', 1, { step: failureStep });
      await waitForSettle();
      await showResultCardInPlace(
        ctx,
        formMsgId,
        configFailedCard(configFailureMessage(failureStep, rollback)),
      );
      return;
    }

    log.info('command', 'config-saved', {
      mode,
      messageReply,
      dmReplyPlacement,
      groupReplyPlacement,
      showToolCalls,
      cotMessages,
      maxConcurrentRuns,
      runIdleTimeoutMinutes,
      requireMentionInGroup,
      larkCliIdentity,
      allowedUsersCount: access.allowedUsers.length,
      allowedChatsCount: access.allowedChats.length,
      adminsCount: access.admins.length,
    });
    await waitForSettle();
    await showResultCardInPlace(
      ctx,
      formMsgId,
      configSavedCard({
        agentKind,
        mode,
        model: normalizeModelSelection(agentKind, model),
        reasoningEffort: nextPreferences.reasoningEffort,
        messageReply,
        dmReplyPlacement,
        groupReplyPlacement,
        showToolCalls,
        cotMessages,
        maxConcurrentRuns,
        runIdleTimeoutMinutes,
        requireMentionInGroup,
        larkCliIdentity,
        allowedUsers: access.allowedUsers,
        allowedChats: access.allowedChats,
        admins: access.admins,
        knownChats: ctx.controls.knownChats ?? [],
      }),
    );

    // "群里不需要 @ bot" only works if the app can actually receive non-@
    // group messages (`im:message.group_msg`). When the user opts in, verify
    // the scope and, if missing, push a one-click re-authorization link.
    if (!requireMentionInGroup) {
      await promptGroupMsgScopeIfMissing(ctx);
    }
  })();
}

function configFailureMessage(step: string, rollback: SettingsApplyError['rollback']): string {
  if (rollback === 'failed') {
    return '保存失败，且 lark-cli 身份策略回滚失败。请执行 /status 检查当前状态。';
  }
  if (rollback === 'restored' && step === 'config.save') {
    return '保存失败，lark-cli 身份策略已回滚。请重新打开 /config 确认当前状态。';
  }
  if (step === 'config.lark-cli-policy') {
    return 'lark-cli 身份策略未生效，未做任何修改。';
  }
  return '配置未写入，未做任何修改。';
}
