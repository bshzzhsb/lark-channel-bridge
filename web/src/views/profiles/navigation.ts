import { agentKinds, localAgents } from "../../../../src/config/agent-kinds";
import type { ProfileInfo } from "../../lib/types";

// 新建向导、分组导航和详情共用 CLI 的类型顺序和显示名称。
export const agents = agentKinds.map((kind) => ({ kind, label: localAgents[kind].displayName }));

export function groupProfiles(profiles: ProfileInfo[]) {
  return agents
    .map((agent) => ({ ...agent, profiles: profiles.filter((p) => p.agentKind === agent.kind) }))
    .filter((group) => group.profiles.length > 0);
}

export function selectProfile(profiles: ProfileInfo[], selected?: string) {
  return profiles.find((p) => p.name === selected)
    ?? profiles.find((p) => p.active)
    ?? profiles[0];
}
