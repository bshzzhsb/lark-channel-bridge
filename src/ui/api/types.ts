import type { LarkCliIdentityPreset, MeetingConfig, ProfileMode } from '@/config/profile/schema';
import type { CotMessagesMode, MessageReplyMode, ReplyPlacement } from '@/config/schema';

/** The settings payload the SPA reads and writes. */
export interface ConfigView {
  profile: string;
  agentKind: string;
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
