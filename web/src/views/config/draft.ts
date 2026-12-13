import type { ConfigView } from "../../lib/types";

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

export function syncRuntime(current: ConfigView, next: ConfigView) {
  return current.profile === next.profile
    ? { ...current, live: next.live, access: next.access }
    : next;
}
