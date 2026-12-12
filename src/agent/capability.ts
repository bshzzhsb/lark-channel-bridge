import type { AgentKind } from '@/config/agent-kinds';
import type { AccessMode } from '@/config/permissions';
import type { ProfileConfig } from '@/config/profile/schema';

import { BRIDGE_SYSTEM_PROMPT } from './bridge-system-prompt';

export type AgentCapabilityId = AgentKind;
export type AgentSessionKind = 'claude-session' | `${Exclude<AgentKind, 'claude'>}-thread`;
export type PromptInjectionMode = 'append-system-prompt' | 'developer-instructions' | 'prompt-prefix';

export interface AgentCapability {
  agentId: AgentCapabilityId;
  sessionKind: AgentSessionKind;
  promptInjection: PromptInjectionMode;
  systemPrompt: string;
  supportsNativeHistory: boolean;
  callback: {
    marker: '__bridge_cb';
    legacyMarkers: string[];
  };
  permissions: {
    maxAccess: AccessMode;
  };
}

export function claudeCapability(profile?: Pick<ProfileConfig, 'permissions'>): AgentCapability {
  const maxAccess = profile?.permissions.maxAccess ?? 'full';
  return {
    agentId: 'claude',
    sessionKind: 'claude-session',
    promptInjection: 'append-system-prompt',
    systemPrompt: BRIDGE_SYSTEM_PROMPT,
    supportsNativeHistory: true,
    callback: {
      marker: '__bridge_cb',
      legacyMarkers: ['__claude_cb'],
    },
    permissions: {
      maxAccess,
    },
  };
}

// 线程标识、历史查询和提示词注入是独立能力，不能从其中一项推断其他项。
function threadCapability(
  agentId: Exclude<AgentKind, 'claude'>,
  profile: Pick<ProfileConfig, 'permissions'>,
): AgentCapability {
  return {
    agentId,
    sessionKind: `${agentId}-thread`,
    promptInjection: agentId === 'codex' ? 'developer-instructions' : 'prompt-prefix',
    systemPrompt: BRIDGE_SYSTEM_PROMPT,
    supportsNativeHistory: agentId === 'codex' || agentId === 'trae',
    callback: { marker: '__bridge_cb', legacyMarkers: [] },
    permissions: { maxAccess: profile.permissions.maxAccess },
  };
}

export function capabilityForProfile(profile: ProfileConfig): AgentCapability {
  return profile.agentKind === 'claude'
    ? claudeCapability(profile)
    : threadCapability(profile.agentKind, profile);
}

export function usesThreadSessions(agentId: AgentCapabilityId): boolean {
  return agentId !== 'claude';
}
