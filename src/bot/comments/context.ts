import type { CommentEvent, LarkChannel } from '@larksuite/channel';

import { log } from '@/core/logger';
import comment from '@/prompts/comment.json';
import { renderPrompt } from '@/prompts/render';

import {
  commentDocumentScopeId,
  commentScopeId,
  commentTokenDigest,
  resolveCommentTarget,
  type ResolvedCommentTarget,
} from './resource';

const SUPPORTED_FILE_TYPES = new Set(['doc', 'docx', 'sheet', 'file']);

export interface ReplyContentElement {
  type: 'text_run' | 'docs_link' | 'person';
  text_run?: { text: string };
  docs_link?: { url: string };
  person?: { user_id: string };
}
export interface CommentReply {
  reply_id?: string;
  content?: { elements?: ReplyContentElement[] };
}

export interface CommentContext {
  question: string;
  quote?: string;
  isWhole: boolean;
  /** The reply_id of the reply that contains the @bot mention — the anchor
   * we react on. Undefined when we couldn't pinpoint a reply (top-level
   * comment with no replies fetched, etc.). */
  targetReplyId?: string;
  /** Text of the replies in this comment thread that came before the @bot
   * reply, chronological. Feishu delivers the whole thread but the bot is only
   * @-ed on one reply; without these it can't see what the thread is about (a
   * bare "说说你的思考" points at a discussion it would otherwise never see). */
  priorReplies: string[];
}

export interface ExtractCommentQuestionInput {
  replyId?: string;
  replies: CommentReply[];
}

export interface ExtractCommentQuestionResult {
  question: string;
  targetReplyId?: string;
}

export type ResolvedTarget = ResolvedCommentTarget;

async function fetchCommentContext(
  channel: LarkChannel,
  target: ResolvedTarget,
  evt: CommentEvent,
): Promise<CommentContext> {
  // The SDK's CommentSurface internalizes the `.get` → paginated `.list`
  // fallback (some comment types return 1069307 on `.get` despite read
  // access). A genuine no-access (1069307 on both) propagates here so the
  // caller's catch can log it as no-access.
  const fetched = await channel.comments.fetch(target, evt.commentId);
  const replies = fetched?.replies ?? [];
  const parsed = extractCommentQuestionFromReplies({ replyId: evt.replyId, replies });
  // The whole thread comes back, but only one reply @-ed the bot. Carry the
  // replies before it as context so the agent sees the discussion it's being
  // pulled into, not just the pointer reply. `targetIdx < 0` (no reply_id, so
  // the parser fell back to the last reply) → everything except that last one.
  const targetIdx = parsed?.targetReplyId
    ? replies.findIndex((reply) => reply.reply_id === parsed.targetReplyId)
    : replies.length - 1;
  const priorReplies = (targetIdx > 0 ? replies.slice(0, targetIdx) : [])
    .map(replyElementsToText)
    .filter((text) => text.length > 0);
  return {
    question: parsed?.question ?? '',
    quote: fetched?.quote,
    isWhole: Boolean(fetched?.isWhole),
    targetReplyId: parsed?.targetReplyId,
    priorReplies,
  };
}

/** Flatten a comment reply's content elements into plain text (text runs and
 * doc links; @-mention `person` elements are dropped as they carry no text). */
function replyElementsToText(reply: CommentReply): string {
  const elements = reply.content?.elements ?? [];
  return elements
    .map((el) => {
      if (el.type === 'text_run') return el.text_run?.text ?? '';
      if (el.type === 'docs_link') return el.docs_link?.url ?? '';
      return '';
    })
    .join('')
    .trim();
}

export function extractCommentQuestionFromReplies(
  input: ExtractCommentQuestionInput,
): ExtractCommentQuestionResult | null {
  let targetReply: CommentReply | undefined;
  if (input.replyId) {
    targetReply = input.replies.find((reply) => reply.reply_id === input.replyId);
  }
  targetReply ??= input.replies.at(-1);
  if (!targetReply) return null;

  const question = replyElementsToText(targetReply);
  return { question, targetReplyId: targetReply.reply_id };
}

export function buildCommentPrompt(target: ResolvedTarget, ctx: CommentContext): string {
  const { fileType, fileToken } = target;
  const read = fileType === 'doc' || fileType === 'docx'
    ? renderPrompt(comment.doc, { fileToken })
    : fileType === 'sheet' ? comment.sheet : comment.file;

  // 先给出选区与历史讨论，再单独标明本轮问题，避免重复引用当前评论。
  const parts = [
    renderPrompt(comment.header, {
      fileType,
      fileToken,
      scope: ctx.isWhole ? comment.whole : comment.inline,
    }),
  ];
  if (ctx.quote) parts.push(renderPrompt(comment.quote, { quote: ctx.quote.replace(/\n/g, '\n> ') }));
  if (ctx.priorReplies.length) {
    const replies = ctx.priorReplies.map((text, i) => `${i + 1}. ${text}`).join('\n');
    parts.push(renderPrompt(comment.history, { replies }));
  }

  parts.push(renderPrompt(comment.question, { question: ctx.question }), read, comment.reply);
  return parts.join('\n\n');
}

function isBridgeSelfReply(channel: LarkChannel, evt: CommentEvent): boolean {
  const botOpenId = (channel as { botIdentity?: { openId?: string } }).botIdentity?.openId;
  if (botOpenId && evt.operator.openId === botOpenId) return true;

  const raw = evt as unknown as Record<string, unknown>;
  if (raw.bridgeReply === true) return true;
  if (raw.bridge_reply === true) return true;

  const metadata = raw.replyMetadata ?? raw.reply_metadata ?? raw.metadata;
  if (!metadata || typeof metadata !== 'object') return false;
  const record = metadata as Record<string, unknown>;
  return (
    record.bridge === true || record.bridgeReply === true || record.source === 'lark-channel-bridge'
  );
}

function preview(text: string): string {
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

export async function resolveMentionTarget(channel: LarkChannel, evt: CommentEvent) {
  const eventDocScopeId = commentDocumentScopeId(evt.fileToken);
  const eventCommentScopeId = commentScopeId(evt.fileToken, evt.commentId);
  // Log every comment event we receive, regardless of whether we'll act on it.
  // `mentionedBot` and `replyId` here let us tell apart top-level comments
  // from thread replies (the latter requires SDK ≥ 1.65.0-alpha.0).
  log.info('comment', 'enter', {
    docScopeId: eventDocScopeId,
    fileType: evt.fileType,
    commentScopeId: eventCommentScopeId,
    replyDigest: evt.replyId ? commentTokenDigest(evt.replyId) : undefined,
    mentionedBot: evt.mentionedBot,
    sender: evt.operator.openId,
  });
  if (!evt.mentionedBot) {
    log.info('comment', 'skip', { reason: 'not-mentioned' });
    return;
  }
  if (!SUPPORTED_FILE_TYPES.has(evt.fileType)) {
    log.info('comment', 'skip', { reason: 'unsupported-fileType', fileType: evt.fileType });
    return;
  }
  if (isBridgeSelfReply(channel, evt)) {
    log.info('comment', 'skip', {
      reason: 'bridge-self-reply',
      commentScopeId: eventCommentScopeId,
    });
    return;
  }
  const target = await resolveCommentTarget(channel, evt);
  if (!target) {
    log.info('comment', 'skip', { reason: 'unsupported-target', commentScopeId: eventCommentScopeId });
    return;
  }
  return target;
}

// 无文档权限或评论正文为空时，在启动 Agent 前结束处理。
export async function readCommentQuestion(
  channel: LarkChannel,
  target: ResolvedTarget,
  evt: CommentEvent,
  runScopeId: string,
) {
  const ctx = await fetchCommentContext(channel, target, evt).catch((err) => {
    const code = (err as { response?: { data?: { code?: number } } })?.response?.data?.code;
    if (code === 1069307) {
      log.warn('comment', 'no-access', { docDigest: commentTokenDigest(target.fileToken) });
    } else {
      log.fail('comment', err, { step: 'fetchCommentContext' });
    }
    return null;
  });
  if (!ctx?.question) {
    log.info('comment', 'skip', { reason: 'empty-question' });
    return;
  }
  log.info('comment', 'parsed', {
    commentScopeId: runScopeId,
    isWhole: ctx.isWhole,
    questionPreview: preview(ctx.question),
    hasQuote: Boolean(ctx.quote),
  });
  return ctx;
}
