import { capabilityForProfile } from '@/agent/capability';
import { resolveModelArg } from '@/agent/models';
import { getAgentStopGraceMs } from '@/config/schema';
import { log } from '@/core/logger';
import { evaluateRunPolicy } from '@/policy/run-policy';
import { RunRejected } from '@/runtime/errors';

import { buildCommentPrompt, readCommentQuestion, resolveMentionTarget } from './context';
import {
  collectCommentResult,
  commentRunRejectedReply,
  postCommentReply,
  REPLY_MAX_CHARS,
  stripMarkdown,
} from './reply';
import { commentDocumentScopeId, commentScopeId } from './resource';
import {
  commentDocumentSessionScopeId,
  commentExecutionScopeId,
  legacyCommentDocumentSessionScopeId,
  markCommentAgentSessionRun,
  recordCommentSessionEvent,
  resolveCommentSession,
  resolveCommentTimeoutMs,
} from './session';
import type { CommentDeps } from './types';
import { managedDefaultWorkspaceForComments, resolveCommentWorkingDirectory } from './workspace';

export type { CommentDeps } from './types';

export {
  type ReplyContentElement,
  type CommentReply,
  type CommentContext,
  type ExtractCommentQuestionInput,
  type ExtractCommentQuestionResult,
  type ResolvedTarget,
  extractCommentQuestionFromReplies,
  buildCommentPrompt,
} from './context';
export { stripMarkdown } from './reply';
export { commentDocumentScopeId, commentScopeId } from './resource';

/**
 * Handle a `comment` event: when the bot is @-mentioned in a cloud-doc
 * comment, fetch the comment text, run the agent, and post the answer as
 * a reply in the same comment thread.
 */
export async function handleCommentMention(deps: CommentDeps): Promise<void> {
  const { channel, evt, sessions, sessionCatalog, workspaces, controls } = deps;
  const target = await resolveMentionTarget(channel, evt);
  if (!target) return;

  const targetDocScopeId = commentDocumentScopeId(target.fileToken);
  const commentThreadScopeId = commentScopeId(evt.fileToken, evt.commentId);
  const runScopeId = commentExecutionScopeId(commentThreadScopeId);
  const docSessionScopeId = commentDocumentSessionScopeId(target.fileToken);
  const legacyDocSessionScopeId = legacyCommentDocumentSessionScopeId(target.fileToken);

  const ctx = await readCommentQuestion(channel, target, evt, runScopeId);
  if (!ctx) return;

  const prompt = buildCommentPrompt(target, ctx);
  const workspace = await resolveCommentWorkingDirectory(
    workspaces.cwdFor(docSessionScopeId) ?? workspaces.cwdFor(legacyDocSessionScopeId),
    controls.profileConfig.workspaces.default,
    managedDefaultWorkspaceForComments(controls),
  );
  const requestedCwd = workspace.requestedCwd;
  const cwdRealpath = workspace.cwdRealpath;
  if (workspace.ok && workspace.fallback) {
    log.info('comment', 'workspace-fallback', {
      reason: workspace.fallback.reason,
      from: workspace.fallback.from,
      to: workspace.fallback.to,
      commentScopeId: runScopeId,
    });
  }
  if (!workspace.ok) {
    log.info('comment', 'skip', {
      reason: 'workspace-rejected',
      code: workspace.reason,
      commentScopeId: runScopeId,
    });
    await postCommentReply(channel, target, evt, `工作目录不可用：${workspace.userVisible}`, {
      isWhole: ctx.isWhole,
    }).catch((err) => {
      log.fail('comment', err, { step: 'postInvalidWorkspaceReply' });
    });
    return;
  }

  // Cloud-doc comments have no streaming UI — the user just sees their
  // @-mention sit there until our reply lands. Mark the triggering reply
  // with a "Typing" reaction up-front so they know we got it; clear it in
  // the finally below regardless of how the run ends.
  const reactionAdded = ctx.targetReplyId
    ? await channel.comments.addReaction(target, ctx.targetReplyId)
    : false;

  try {
    const capability = capabilityForProfile(controls.profileConfig);
    const commentTimeoutMs = resolveCommentTimeoutMs(sessions, runScopeId, commentThreadScopeId);

    const policy = evaluateRunPolicy({
      scope: {
        source: 'comment',
        actorId: evt.operator.openId,
        commentScopeId: docSessionScopeId,
        resourceBindings: [{ kind: 'doc', id: targetDocScopeId, verified: true }],
      },
      attachments: [],
      prompt,
      requestedCwd,
      cwdRealpath,
      access: { ok: true, reason: 'comment-mention' },
      capability,
      profileConfig: controls.profileConfig,
      now: Date.now(),
      codexHome: controls.profileConfig.codex?.codexHome,
      inheritCodexHome: controls.profileConfig.codex?.inheritCodexHome,
      ...(typeof commentTimeoutMs === 'number' ? { ttlMs: commentTimeoutMs } : {}),
    });
    if (!policy.ok) {
      log.warn('policy', 'denied', {
        scope: runScopeId,
        source: 'comment',
        code: policy.rejectReason.code,
      });
      if (policy.rejectReason.code === 'agent-access-unsupported') {
        await postCommentReply(channel, target, evt, policy.rejectReason.userVisible, {
          isWhole: ctx.isWhole,
        }).catch((err) => {
          log.fail('comment', err, { step: 'postRunRejectedReply' });
        });
      }
      return;
    }
    const commentExpiresAt = typeof commentTimeoutMs === 'number' ? policy.expiresAt : undefined;

    const agentSessionRun = markCommentAgentSessionRun(docSessionScopeId);
    try {
      const { sessionId, threadId } = resolveCommentSession(
        deps,
        policy,
        capability,
        target.fileToken,
        runScopeId,
        agentSessionRun.wasActive,
      );

      const execution = await deps.executor
        .submit({
          scopeId: runScopeId,
          model: resolveModelArg(capability.agentId, controls.profileConfig.preferences.model),
          reasoningEffort: controls.profileConfig.preferences.reasoningEffort,
          agentOptions: controls.profileConfig.preferences.agentOptions,
          policy,
          sessionId,
          threadId,
          stopGraceMs: getAgentStopGraceMs(controls.cfg),
          observability: {
            profile: controls.profile,
            agent: capability.agentId,
            source: 'comment',
            stage: 'submit',
          },
        })
        .catch(async (err: unknown) => {
          if (err instanceof RunRejected) {
            log.info('comment', 'skip', {
              reason: err.code,
              commentScopeId: runScopeId,
            });
            const reply = commentRunRejectedReply(err.code);
            if (reply) {
              await postCommentReply(channel, target, evt, reply, { isWhole: ctx.isWhole }).catch(
                (replyErr) => {
                  log.fail('comment', replyErr, { step: 'postRunRejectedReply' });
                },
              );
            }
            return undefined;
          }
          throw err;
        });
      if (!execution) return;
      const { answer, errorMsg, timedOut } = await collectCommentResult(
        execution,
        runScopeId,
        commentExpiresAt,
        (event) => {
          recordCommentSessionEvent({
            scopeId: docSessionScopeId,
            sessions,
            sessionCatalog,
            capability,
            policy,
            event,
          });
          if (capability.agentId === 'claude' && event.type === 'system' && event.sessionId)
            sessions.set(docSessionScopeId, event.sessionId, policy.cwdRealpath);
        },
      );

      if (timedOut) {
        log.info('comment', 'reply-skip', {
          reason: 'policy-expired',
          commentScopeId: runScopeId,
        });
        await postCommentReply(channel, target, evt, '本次评论任务已超时，请重新 @ 我。', {
          isWhole: ctx.isWhole,
        }).catch((err) => {
          log.fail('comment', err, { step: 'postTimeoutReply' });
        });
        return;
      }

      if (execution.handle.interrupted) {
        log.info('comment', 'reply-skip', {
          reason: 'interrupted',
          commentScopeId: runScopeId,
        });
        return;
      }

      let reply = stripMarkdown(answer.trim());
      if (errorMsg) reply = `⚠️ ${deps.agent.displayName} 报错：${errorMsg}`;
      if (!reply) reply = '（无回复内容）';
      if (reply.length > REPLY_MAX_CHARS) reply = `${reply.slice(0, REPLY_MAX_CHARS - 1)}…`;

      await postCommentReply(channel, target, evt, reply, { isWhole: ctx.isWhole }).catch((err) => {
        log.fail('comment', err, { step: 'postCommentReply' });
        log.warn('comment', 'reply_failed', {
          commentScopeId: runScopeId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } finally {
      agentSessionRun.release();
    }
  } finally {
    if (reactionAdded && ctx.targetReplyId) {
      await channel.comments.removeReaction(target, ctx.targetReplyId);
    }
  }
}
