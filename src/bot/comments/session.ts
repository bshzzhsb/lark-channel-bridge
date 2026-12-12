import { randomUUID } from 'node:crypto';

import { capabilityForProfile, usesThreadSessions } from '@/agent/capability';
import { log } from '@/core/logger';
import type { RunPolicyAllow } from '@/policy/run-policy';

import { recordRunSessionEvent } from '../run-flow';
import { commentTokenDigest } from './resource';
import type { CommentDeps } from './types';

const activeCommentAgentSessionRuns = new Map<string, number>();

export function recordCommentSessionEvent(input: Parameters<typeof recordRunSessionEvent>[0]): void {
  const event =
    input.event.type === 'system' ? { ...input.event, cwd: input.policy.cwdRealpath } : input.event;
  recordRunSessionEvent({ ...input, event });
}

export function commentExecutionScopeId(commentThreadScopeId: string): string {
  return `${commentThreadScopeId}:${randomUUID().slice(0, 12)}`;
}

export function commentDocumentSessionScopeId(fileToken: string): string {
  return `doc:${commentTokenDigest(fileToken)}`;
}

export function legacyCommentDocumentSessionScopeId(fileToken: string): string {
  return `doc:${fileToken}`;
}

export function markCommentAgentSessionRun(scopeId: string): {
  wasActive: boolean;
  release(): void;
} {
  const count = activeCommentAgentSessionRuns.get(scopeId) ?? 0;
  activeCommentAgentSessionRuns.set(scopeId, count + 1);
  let released = false;
  return {
    wasActive: count > 0,
    release() {
      if (released) return;
      released = true;
      const next = (activeCommentAgentSessionRuns.get(scopeId) ?? 1) - 1;
      if (next > 0) {
        activeCommentAgentSessionRuns.set(scopeId, next);
      } else {
        activeCommentAgentSessionRuns.delete(scopeId);
      }
    },
  };
}

// 同一文档已有活跃回合时，新评论独立执行，避免并发复用同一会话。
export function resolveCommentSession(
  { sessions, sessionCatalog }: CommentDeps,
  policy: RunPolicyAllow,
  capability: ReturnType<typeof capabilityForProfile>,
  fileToken: string,
  runScopeId: string,
  wasActive: boolean,
) {
  const agentSessionScopeId = commentDocumentSessionScopeId(fileToken);
  const legacyDocSessionScopeId = legacyCommentDocumentSessionScopeId(fileToken);
  const { cwdRealpath } = policy;
  const canResumeAgentSession = !wasActive;
  const catalogEntry = canResumeAgentSession
    ? (sessionCatalog?.activeFor({
        scopeId: agentSessionScopeId,
        agentId: capability.agentId,
        cwdRealpath,
        policyFingerprint: policy.policyFingerprint,
      }) ??
      sessionCatalog?.activeFor({
        scopeId: legacyDocSessionScopeId,
        agentId: capability.agentId,
        cwdRealpath,
        policyFingerprint: policy.policyFingerprint,
      }))
    : undefined;
  const sessionId =
    canResumeAgentSession && capability.agentId === 'claude'
      ? (sessions.resumeFor(agentSessionScopeId, cwdRealpath) ??
        sessions.resumeFor(legacyDocSessionScopeId, cwdRealpath))
      : undefined;
  const threadId = usesThreadSessions(capability.agentId) ? catalogEntry?.threadId : undefined;
  log.info('comment', 'session', {
    commentScopeId: runScopeId,
    sessionScopeId: agentSessionScopeId,
    resume: Boolean(sessionId ?? threadId),
    sessionScopeActive: wasActive,
    cwd: cwdRealpath,
  });

  return { sessionId, threadId };
}

export function resolveCommentTimeoutMs(
  sessions: CommentDeps['sessions'],
  runScopeId: string,
  threadScopeId: string,
): number | undefined {
  // 当前运行显式设为 0 时禁用超时，仅在没有设置时继承评论线程的配置。
  const minutes =
    sessions.getIdleTimeoutMinutes(runScopeId) ?? sessions.getIdleTimeoutMinutes(threadScopeId);
  if (minutes === undefined || minutes <= 0) return undefined;

  const timeoutMs = minutes * 60_000;
  log.info('comment', 'timeout-watchdog', { commentScopeId: runScopeId, timeoutMs });
  return timeoutMs;
}
