import type { ConfigView } from "../../lib/types";

// 即时写入的访问控制与运行状态不属于草稿，比较和提交只使用同一组可保存字段。
export function settingsPayload(cfg: ConfigView) {
  return {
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
