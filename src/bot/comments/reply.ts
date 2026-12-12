import type { CommentEvent, LarkChannel } from '@larksuite/channel';

import { resolveMessages } from '@/agent/messages';
import type { AgentEvent } from '@/agent/types';
import { log } from '@/core/logger';
import { RunRejected } from '@/runtime/errors';
import type { RunExecution } from '@/runtime/run-executor';

import type { ResolvedTarget } from './context';

// File types supported by drive.v1.fileComment.get; other types (slides,
// bitable, mindnote) use different APIs and are out of scope for now.
export const REPLY_MAX_CHARS = 2000;

export function commentRunRejectedReply(code: RunRejected['code']): string | undefined {
  switch (code) {
    case 'run-already-active':
      return '当前评论线程已有任务在执行，请稍后再试。';
    case 'pool-full':
      return '当前任务较多，请稍后再试。';
    case 'reconnect-in-progress':
      return '当前 bot 正在重连，请稍后再试。';
    case 'policy-expired':
      return '本次评论任务已超时，请重新 @ 我。';
  }
}

/**
 * Strip the most common markdown markers so a plain-text comment doesn't
 * show literal `**` / `#` / `> ` etc. Conservative — only touches bold,
 * italic, headings, blockquote, list bullets, and inline code.
 */
export function stripMarkdown(s: string): string {
  return (
    s
      // headings: "# foo" -> "foo"
      .replace(/^#{1,6}\s+/gm, '')
      // bold/italic: **foo** / __foo__ / *foo* / _foo_
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/(?<![*\w])\*([^*\n]+)\*(?!\w)/g, '$1')
      .replace(/(?<![_\w])_([^_\n]+)_(?!\w)/g, '$1')
      // inline code: `foo`
      .replace(/`([^`]+)`/g, '$1')
      // unordered list bullets: "- foo" / "* foo"
      .replace(/^[-*]\s+/gm, '')
      // blockquote
      .replace(/^>\s?/gm, '')
      // remove fenced code-block backticks but keep contents
      .replace(/```[a-zA-Z]*\n?/g, '')
      .replace(/```/g, '')
  );
}

async function nextCommentEvent(
  iterator: AsyncIterator<AgentEvent>,
  expiresAt: number | undefined,
): Promise<IteratorResult<AgentEvent> | 'expired'> {
  if (expiresAt === undefined) {
    return iterator.next();
  }
  const delayMs = Math.max(0, expiresAt - Date.now() + 1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<'expired'>((resolve) => {
        timer = setTimeout(() => resolve('expired'), delayMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function postCommentReply(
  channel: LarkChannel,
  target: ResolvedTarget,
  evt: CommentEvent,
  text: string,
  opts: { isWhole?: boolean } = {},
): Promise<void> {
  // CommentSurface tries in-thread first and, on the 1069302 that whole-doc
  // comments return (no thread, only a flat list), falls back to posting a
  // fresh top-level comment. When we already know it's whole-document, skip
  // the doomed probe with `topLevel`.
  await channel.comments.reply(target, evt.commentId, text, { topLevel: opts.isWhole });
}

// 到达终态立即关闭订阅，避免等待 Agent 的后台清理。
export async function collectCommentResult(
  execution: RunExecution,
  runScopeId: string,
  commentExpiresAt: number | undefined,
  onEvent: (event: AgentEvent) => void,
) {
  let answer = '';
  let errorMsg: string | undefined;
  let terminal = false;
  let timedOut = false;
  const eventStream = resolveMessages(execution.subscribe());
  try {
    while (true) {
      const next = await nextCommentEvent(eventStream, commentExpiresAt);
      if (next === 'expired' || (commentExpiresAt !== undefined && Date.now() > commentExpiresAt)) {
        await execution.stop().catch((err) => {
          log.warn('comment', 'expired-stop-failed', {
            commentScopeId: runScopeId,
            err: err instanceof Error ? err.message : String(err),
          });
        });
        timedOut = true;
        terminal = true;
        break;
      }
      if (next.done || execution.handle.interrupted) {
        terminal = true;
        break;
      }
      const e = next.value;
      onEvent(e);
      switch (e.type) {
        case 'final_text':
          answer = e.content;
          break;
        case 'error':
          errorMsg = e.message;
          terminal = true;
          break;
        case 'done':
          terminal = true;
          break;
      }
      // Don't wait for the subprocess to actually close stdout — break as soon
      // as we have the final result. Some claude versions hang briefly post-
      // result on telemetry, which would leave the for-await stuck forever.
      if (terminal) break;
    }
  } finally {
    await eventStream.return(undefined);
  }

  return { answer, errorMsg, timedOut };
}
