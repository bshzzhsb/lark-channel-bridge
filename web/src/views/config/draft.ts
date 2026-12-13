import type { ConfigView } from "../../lib/types";

export type SettingsTab = "general" | "meeting" | "advanced";

// 即时写入的访问控制与运行状态不属于草稿，比较和提交只使用同一组可保存字段。
export function settingsPayload(cfg: ConfigView, saved?: ConfigView) {
  // 仅提交已修改的执行设置，避免旧页面在保存消息偏好时覆盖权限。
  const execution: Partial<ConfigView> = {};
  for (const key of ["workspace", "permissions", "attachments", "agentStopGraceMs"] as const) {
    if (JSON.stringify(cfg[key]) !== JSON.stringify(saved?.[key])) Object.assign(execution, { [key]: cfg[key] });
  }
  return {
    ...execution,
    mode: cfg.mode,
    meeting: cfg.meeting,
    model: cfg.model,
    reasoningEffort: cfg.reasoningEffort || "",
    agentOptions: cfg.agentOptions ?? {},
    messageReply: cfg.messageReply,
    dmReplyPlacement: cfg.dmReplyPlacement,
    groupReplyPlacement: cfg.groupReplyPlacement,
    showToolCalls: cfg.showToolCalls,
    cotMessages: cfg.cotMessages,
    maxConcurrentRuns: cfg.maxConcurrentRuns,
    runIdleTimeoutMinutes: cfg.runIdleTimeoutMinutes,
    requireMentionInGroup: cfg.requireMentionInGroup,
    larkCliIdentity: cfg.larkCliIdentity,
  };
}

export function hasChanges(saved: ConfigView, draft: ConfigView) {
  return JSON.stringify(settingsPayload(saved)) !== JSON.stringify(settingsPayload(draft));
}

export function requiresRestart(saved: ConfigView, draft: ConfigView): boolean {
  return (
    saved.meeting.enabled !== draft.meeting.enabled ||
    saved.meeting.pollIntervalMs !== draft.meeting.pollIntervalMs ||
    (["agy", "doubao"] as const).some(
      (kind) => saved.permissions?.[kind]?.permissionMode !== draft.permissions?.[kind]?.permissionMode,
    )
  );
}

function countGeneralChanges(saved: ConfigView, draft: ConfigView): number {
  let count = 0;
  const pairs: [unknown, unknown][] = [
    [saved.mode, draft.mode],
    [saved.larkCliIdentity, draft.larkCliIdentity],
    [saved.workspace, draft.workspace],
    [saved.model, draft.model],
    [saved.reasoningEffort || "", draft.reasoningEffort || ""],
    [saved.agentOptions ?? {}, draft.agentOptions ?? {}],
    [saved.messageReply, draft.messageReply],
    [saved.dmReplyPlacement, draft.dmReplyPlacement],
    [saved.groupReplyPlacement, draft.groupReplyPlacement],
    [saved.requireMentionInGroup, draft.requireMentionInGroup],
    [saved.showToolCalls, draft.showToolCalls],
    [saved.cotMessages, draft.cotMessages],
    [saved.maxConcurrentRuns, draft.maxConcurrentRuns],
    [saved.runIdleTimeoutMinutes, draft.runIdleTimeoutMinutes],
  ];
  for (const [a, b] of pairs) {
    if (JSON.stringify(a) !== JSON.stringify(b)) count++;
  }

  const sp = saved.permissions;
  const dp = draft.permissions;
  if (JSON.stringify(sp) !== JSON.stringify(dp)) {
    const permPairs: [unknown, unknown][] = [
      [sp?.defaultAccess, dp?.defaultAccess],
      [sp?.maxAccess, dp?.maxAccess],
      [sp?.claude?.permissionMode, dp?.claude?.permissionMode],
      [sp?.agy?.permissionMode, dp?.agy?.permissionMode],
      [sp?.doubao?.permissionMode, dp?.doubao?.permissionMode],
    ];
    let permDiffs = 0;
    for (const [a, b] of permPairs) {
      if (a !== b) permDiffs++;
    }
    count += permDiffs || 1;
  }

  return count;
}

function countMeetingChanges(saved: ConfigView, draft: ConfigView): number {
  const sm = saved.meeting;
  const dm = draft.meeting;
  const pairs: [unknown, unknown][] = [
    [sm.enabled, dm.enabled],
    [sm.respondIn, dm.respondIn],
    [sm.trigger, dm.trigger],
    [sm.transcript.keep, dm.transcript.keep],
    [sm.transcript.stabilizeMs, dm.transcript.stabilizeMs],
    [sm.autoJoinOnInvite, dm.autoJoinOnInvite],
    [sm.summaryOnEnd, dm.summaryOnEnd],
    [sm.summaryTarget, dm.summaryTarget],
  ];
  return pairs.filter(([a, b]) => a !== b).length;
}

function countAdvancedChanges(saved: ConfigView, draft: ConfigView): number {
  let count = 0;
  if (saved.agentStopGraceMs !== draft.agentStopGraceMs) count++;
  if (saved.meeting.pollIntervalMs !== draft.meeting.pollIntervalMs) count++;

  const sa = saved.attachments;
  const da = draft.attachments;
  if (JSON.stringify(sa) !== JSON.stringify(da)) {
    const keys = new Set([...Object.keys(sa ?? {}), ...Object.keys(da ?? {})]);
    let attachDiffs = 0;
    for (const key of keys) {
      const k = key as keyof NonNullable<ConfigView["attachments"]>;
      if (sa?.[k] !== da?.[k]) attachDiffs++;
    }
    count += attachDiffs || 1;
  }

  return count;
}

/** 统计各设置页签的未保存变更数与是否需要重启，用于 Tab 橙点与浮现保存栏。 */
export function dirtySummary(
  saved: ConfigView,
  draft: ConfigView,
): { tabs: SettingsTab[]; count: number; needsRestart: boolean } {
  const byTab: [SettingsTab, number][] = [
    ["general", countGeneralChanges(saved, draft)],
    ["meeting", countMeetingChanges(saved, draft)],
    ["advanced", countAdvancedChanges(saved, draft)],
  ];
  const tabs = byTab.filter(([, n]) => n > 0).map(([tab]) => tab);
  const count = byTab.reduce((sum, [, n]) => sum + n, 0);
  return {
    tabs,
    count: count || (hasChanges(saved, draft) ? 1 : 0),
    needsRestart: requiresRestart(saved, draft),
  };
}

export function syncRuntime(current: ConfigView, next: ConfigView) {
  return current.profile === next.profile
    ? { ...current, live: next.live, access: next.access }
    : next;
}
