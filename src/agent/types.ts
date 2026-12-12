import type { ClaudePermissionMode, CodexSandboxMode } from '@/config/permissions';

import type { AgentAvailability } from './preflight';

export type { ClaudePermissionMode } from '@/config/permissions';

export type MessagePhase = 'commentary' | 'partial_answer' | 'final_answer';

export type AgentEvent =
  | { type: 'system'; sessionId?: string; threadId?: string; cwd?: string; model?: string }
  | { type: 'message_start'; id: string; phase?: MessagePhase }
  | { type: 'text'; delta: string; messageId?: string }
  | { type: 'message_end'; id: string; phase?: MessagePhase; text?: string }
  | { type: 'activity' }
  | { type: 'final_text'; content: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; output: string; isError: boolean }
  | {
      type: 'usage';
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
      reasoningOutputTokens?: number;
      costUsd?: number;
    }
  | {
      type: 'done';
      sessionId?: string;
      threadId?: string;
      terminationReason: 'normal' | 'interrupted' | 'timeout';
    }
  | { type: 'error'; message: string; terminationReason: 'failed' | 'interrupted' | 'timeout' };

export const CLAUDE_DEFAULT_PERMISSION_MODE: ClaudePermissionMode = 'bypassPermissions';

export interface AgentRunOptions {
  runId: string;
  prompt: string;
  cwd?: string;
  sessionId?: string;
  threadId?: string;
  model?: string;
  reasoningEffort?: string;
  agentOptions?: Record<string, string>;
  approve?: import('@/agent/types').Approval;
  images?: readonly string[];
  sandbox?: CodexSandboxMode;
  permissionMode?: ClaudePermissionMode;
  /**
   * Grace period (ms) between SIGTERM and SIGKILL when stop() is called on
   * the returned run. Lets the agent (and any subprocess it spawned, e.g.
   * lark-cli mid-OAuth) clean up before the kernel reaps the tree.
   * Adapters that don't kill via signals are free to ignore this. Defaults
   * are adapter-specific.
  */
  stopGraceMs?: number;
}

export interface AgentRun {
  readonly runId: string;
  readonly events: AsyncIterable<AgentEvent>;
  stop(): Promise<void>;
  /** Wait for this turn's cleanup. Shared protocol processes may remain alive. */
  waitForExit(timeoutMs: number): Promise<boolean>;
}

/**
 * The bridge bot's own IM identity, resolved by the channel after the WS
 * handshake (`/open-apis/bot/v3/info`). Injected into adapters so the agent
 * system prompt can state "this open_id is you" with the real value.
 */
export interface AgentBotIdentity {
  openId: string;
  name?: string;
}

export interface AgentAdapter {
  readonly id: string;
  readonly displayName: string;
  isAvailable(): Promise<boolean>;
  checkAvailability?(): Promise<AgentAvailability>;
  prepareRun?(opts: AgentRunOptions): Promise<void>;
  discover?(cwd: string, model?: string): Promise<AgentDiscovery>;
  releaseSession?(id:string):void;
  dispose?(): Promise<void>;
  run(opts: AgentRunOptions): AgentRun;
  /**
   * Late-bound identity injection: the adapter is constructed before the
   * channel connects, so the channel calls this once botIdentity is known.
   * Adapters that don't bake identity into their prompts may omit it.
   */
  setBotIdentity?(identity: AgentBotIdentity): void;
}

export interface AgentModel {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string;
  supportsImage?: boolean;
  contextWindow?: number;
}

export interface AgentDiscovery {
  protocol: 'codex-app-server' | 'claude-sdk' | 'acp';
  models: AgentModel[];
  options: { id: string; name: string; values: string[] }[];
  sessionResume: boolean;
  sessionList: boolean;
  sessionFork: boolean;
  imageInput: boolean;
  accountQuota?: unknown;
  warning?: string;
}
export type Approval = (description: string, signal: AbortSignal) => Promise<boolean>;
