import type { KnownChat } from '@/bot/lark-info';
import type { AgentKind, LarkCliIdentityPreset, ProfileMode } from '@/config/profile/schema';
import type { CotMessagesMode, MessageReplyMode, ReplyPlacement } from '@/config/schema';

export interface ConfigFormOpts {
  /** Profile's agent kind, used in the saved summary. */
  agentKind: AgentKind;
  /** Deployment mode: 'personal' (default) or 'team'. */
  mode: ProfileMode;
  /** Current model ID or alias; `DEFAULT_MODEL` represents an empty input. */
  model: string;
  discovery?: import('@/agent/types').AgentDiscovery;
  reasoningEffort?: string;
  speed?: string;
  discoveryError?: string;
  messageReply: MessageReplyMode;
  dmReplyPlacement: ReplyPlacement;
  groupReplyPlacement: ReplyPlacement;
  showToolCalls: boolean;
  cotMessages: CotMessagesMode;
  maxConcurrentRuns: number;
  /** 0 means "disabled". */
  runIdleTimeoutMinutes: number;
  requireMentionInGroup: boolean;
  larkCliIdentity: LarkCliIdentityPreset;
  allowedUsers: string[];
  allowedChats: string[];
  admins: string[];
  knownChats: KnownChat[];
  /** URL of the running standalone web console. Shown
   * at the top of the card when present; omitted when no console is running. */
  consoleUrl?: string;
}
