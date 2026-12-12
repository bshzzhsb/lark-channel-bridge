import type { LarkChannel, NormalizedMessage } from '@larksuite/channel';

import type { AgentRunContextMessage } from '@/agent/prompt';
import type { AgentAdapter } from '@/agent/types';
import type { ActiveRuns } from '@/bot/active-runs';
import type { GuardManager } from '@/bot/guard';
import type { KnownChat } from '@/bot/lark-info';
import type { ProcessPool } from '@/bot/process-pool';
import type { ProfileConfig } from '@/config/profile/schema';
import type { AppConfig, CotMessagesMode } from '@/config/schema';
import type { MeetingManager } from '@/meeting/manager';
import { type OwnerRefreshState } from '@/policy/access';
import type { RunExecutor } from '@/runtime/run-executor';
import type { SessionCatalog, SessionCatalogIdentity } from '@/session/catalog';
import type { SessionSummary } from '@/session/history/claude';
import type { listCodexThreadHistory } from '@/session/history/codex';
import type { listTraeThreadHistory } from '@/session/history/trae';
import type { SessionStore } from '@/session/store';
import type { WorkspaceStore } from '@/workspace/store';

export interface Controls {
  profile: string;
  profileConfig: ProfileConfig;
  botOwnerId?: string;
  ownerRefreshState: OwnerRefreshState;
  ownerRefreshedAt?: number;
  ownerRefreshError?: string;
  refreshOwner(channel?: LarkChannel): Promise<void>;
  /** Restart the bridge in-process: disconnect WS, kill claude runs, reload
   * config, reconnect with the new credentials. */
  restart(opts?: { wait?: boolean }): Promise<void>;
  /** Stop this whole process gracefully (disconnect + exit). Used by /exit
   * when the user targets the receiving process itself. */
  exit(): Promise<void>;
  /** Path to the config file the bridge was started with. */
  configPath: string;
  /** The current app config (snapshot at startChannel time). */
  cfg: AppConfig;
  /** This process's short id in the registry. Used by /ps to highlight the
   * receiving process and by /exit to detect self-target. */
  processId: string;
  /** Groups the bot currently belongs to, used to render and bulk-manage access. */
  knownChats?: KnownChat[];
  /** In-meeting agent manager; present only while the channel is connected and
   * `meeting.enabled` is on. Late-bound by startChannel. */
  meeting?: MeetingManager;
}

export interface CommandContext {
  guard?: GuardManager;
  channel: LarkChannel;
  msg: NormalizedMessage;
  /**
   * Session scope string. Root messages use chatId; existing topics use a
   * thread scope or the stable root-message scope created by this bot.
   * All handlers should read/write
   * session / workspace / activeRuns through this — never through
   * `msg.chatId` directly.
   */
  scope: string;
  /** Resolved chat mode for `msg.chatId`. Used by /status to surface the
   * scope semantic to the user (`topic` shows "话题独立 session"). */
  chatMode: 'p2p' | 'group' | 'topic';
  /** Card actions can know they are in a topic even if Feishu omits thread_id. */
  replyInThread?: boolean;
  sessions: SessionStore;
  sessionCatalog?: SessionCatalog;
  sessionCatalogIdentity?: SessionCatalogIdentity;
  workspaces: WorkspaceStore;
  agent: AgentAdapter;
  activeRuns: ActiveRuns;
  processPool?: ProcessPool;
  runExecutor?: RunExecutor;
  /** Clear queued messages according to the command's queue policy. */
  clearPending?: (scope: string) => void;
  /** Start one agent run through the channel's shared run pipeline. */
  runAgent?: (request: AgentRunRequest) => Promise<AgentRunResult>;
  controls: Controls;
  codexHistoryProvider?: typeof listCodexThreadHistory;
  traeHistoryProvider?: typeof listTraeThreadHistory;
  claudeHistoryProvider?: (cwd: string, limit: number) => Promise<SessionSummary[]>;
  /** Set when invoked from a CardKit 2.0 form submit. Keys are input `name`s. */
  formValue?: Record<string, unknown>;
  /** True when this invocation came from a card button click rather than a
   * text command. Determines whether to update the existing card vs send a
   * new one. */
  fromCardAction?: boolean;
}

export interface AgentRunOptions {
  /** Prior chat messages used as background, separate from the triggering message. */
  contextMessages?: AgentRunContextMessage[];
  /** Additional bridge instructions, applied to generated and custom prompts. */
  instructions?: string[];
  /** Recheck a queued run before preparing its prompt; false skips execution. */
  beforeRun?: () => Promise<boolean>;
  /** Decide whether to send after completion; uses a standalone final reply. */
  shouldSendReply?: (result: { finalText?: string; error?: string }) => boolean;
  /** Resolve the final reply's mention IDs at send time, overriding completionMentions. */
  resolveCompletionMentions?: () => string[];
  /** Observe successfully created COT progress messages. */
  onProgress?: (messageId: string) => Promise<void>;
  /** Set false when the caller manages the pending reaction. Defaults to true. */
  pendingReaction?: boolean;
  prompt?: string;
  sendOpts?: { replyTo: string; replyInThread: boolean };
  cot?: AgentRunCotOptions;
  /** Restrict this run further than the profile's configured access. */
  access?: 'profile' | 'read-only';
  /** Suppress the final chat reply and return the agent's final text instead. */
  reply?: 'normal' | 'silent';
  /** Mention these users' open IDs in the final result message only. */
  completionMentions?: string[];
  /** Do not persist this run's session events. */
  persistSession?: boolean;
  stage?: string;
  /** Create a standalone message/COT anchor for this run. */
  sessionAnchor?: {
    title: string;
    fallbackMessage: string;
    /** A new topic gives the task its own session; otherwise reuse the current scope. */
    placement: 'current' | 'new-topic';
  };
}

export interface AgentRunCotOptions {
  stepName?: string;
  inputPreview?: string;
  detail?: Exclude<CotMessagesMode, 'off'>;
  /** Called once when the COT message has been created successfully. */
  onCreated?: () => void;
}

export interface AgentRunRequest extends AgentRunOptions {
  message: NormalizedMessage;
  scopeId: string;
  mode: 'p2p' | 'group' | 'topic';
}

export interface AgentRunResult {
  replyMessageId?: string;
  scopeId: string;
  anchorMessageId?: string;
  finalText?: string;
  sessionId?: string;
  threadId?: string;
  cwdRealpath?: string;
  error?: string;
  errorReported?: boolean;
}

export type Handler = (args: string, ctx: CommandContext) => Promise<void>;
