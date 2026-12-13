import type { AgentKind } from '../../config/agent-kinds';
import type { PermissionConfig } from '../../config/permissions';
import type { AttachmentConfig, LarkCliIdentityPreset, MeetingConfig, ProfileMode } from '../../config/profile/types';
import type { CotMessagesMode, MessageReplyMode, ReplyPlacement } from '../../config/schema';

/** The settings payload the SPA reads and writes. */
export interface ConfigView {
  workspace?: string;
  permissions?: PermissionConfig;
  attachments?: AttachmentConfig;
  agentStopGraceMs?: number;
  profile: string;
  agentKind: AgentKind;
  mode: ProfileMode;
  model: string;
  reasoningEffort?: string;
  agentOptions?: Record<string, string>;
  messageReply: MessageReplyMode;
  dmReplyPlacement: ReplyPlacement;
  groupReplyPlacement: ReplyPlacement;
  showToolCalls: boolean;
  cotMessages: CotMessagesMode;
  maxConcurrentRuns: number;
  runIdleTimeoutMinutes: number;
  requireMentionInGroup: boolean;
  larkCliIdentity: LarkCliIdentityPreset;
  meeting: MeetingConfig;
  access: {
    allowedUsers: string[];
    allowedChats: string[];
    admins: string[];
    /** Per-chat @-mention override (chat_id → bool); overrides the global
     * requireMentionInGroup. Absent chats follow the global setting. */
    chatRequireMention: Record<string, boolean>;
  };
  /** True when edits to this profile apply in its running process. */
  live: boolean;
}

// 提供方只返回脱敏视图，原始密钥永远不属于响应类型。
export interface StartupView {
  revision: string;
  agentKind: AgentKind;
  binaries: Partial<Record<Exclude<AgentKind, 'claude'>, string>>;
  codexHome: string;
  inheritCodexHome: boolean;
  ignoreRules: boolean;
  ignoreUserConfig: boolean;
  appId: string;
  tenant: string;
  reference: unknown;
  secrets: unknown;
  globalSecrets: unknown;
}
