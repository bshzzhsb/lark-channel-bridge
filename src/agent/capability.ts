import type { AgentKind } from '@/config/agent-kinds';
import type { AccessMode } from '@/config/permissions';
import type { ProfileConfig } from '@/config/profile-schema';

import { BRIDGE_SYSTEM_PROMPT } from './bridge-system-prompt';

export type AgentCapabilityId = AgentKind;
export type AgentSessionKind = 'claude-session' | `${Exclude<AgentKind, 'claude'>}-thread`;
export type PromptInjectionMode = 'append-system-prompt' | 'stdin-prefix';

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

export function codexCapability(profile: Pick<ProfileConfig, 'permissions'>): AgentCapability {
  const maxAccess = profile.permissions.maxAccess;
  return {
    agentId: 'codex',
    sessionKind: 'codex-thread',
    promptInjection: 'stdin-prefix',
    systemPrompt: BRIDGE_SYSTEM_PROMPT,
    supportsNativeHistory: false,
    callback: {
      marker: '__bridge_cb',
      legacyMarkers: [],
    },
    permissions: {
      maxAccess,
    },
  };
}

export function traeCapability(profile: Pick<ProfileConfig, 'permissions'>): AgentCapability {
  return { ...codexCapability(profile), agentId: 'trae', sessionKind: 'trae-thread', supportsNativeHistory: true };
}

export function capabilityForProfile(profile: ProfileConfig): AgentCapability {
  switch (profile.agentKind) {
    case 'claude': return claudeCapability(profile);
    case 'codex': return codexCapability(profile);
    case 'trae': return traeCapability(profile);
    case 'doubao':
    case 'agy': return { ...codexCapability(profile), agentId: profile.agentKind, sessionKind: `${profile.agentKind}-thread` };
  }
}

export function usesThreadSessions(agentId: AgentCapabilityId): boolean {
  return agentId !== 'claude';
}
