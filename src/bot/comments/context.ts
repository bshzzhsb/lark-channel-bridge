import type { CommentEvent, LarkChannel } from '@larksuite/channel';

import { log } from '@/core/logger';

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
  const docUrl = `https://feishu.cn/${target.fileType}/${target.fileToken}`;
  const parts: string[] = [];
  parts.push('我在飞书云文档里被 @了。文档信息：');
  parts.push(`- 链接：${docUrl}`);
  parts.push(`- file_token：${target.fileToken}`);
  parts.push(`- 类型：${target.fileType}`);
  parts.push(`- 评论范围：${ctx.isWhole ? '全文评论（针对整篇）' : '行内评论（针对选中文字）'}`);
  if (ctx.quote) {
    parts.push('');
    parts.push(`用户选中的原文：\n> ${ctx.quote.replace(/\n/g, '\n> ')}`);
  }
  if (ctx.priorReplies.length > 0) {
    parts.push('');
    parts.push('这条评论 thread 里此前的讨论（按时间顺序，@你的那条不在其中）：');
    ctx.priorReplies.forEach((text, i) => {
      parts.push(`${i + 1}. ${text}`);
    });
  }
  parts.push('');
  parts.push(`用户的问题：${ctx.question}`);
  parts.push('');
  parts.push(commentReadInstruction(target));
  parts.push('');
  parts.push(
    '评论回复由 bridge 负责：不要调用云文档评论或回复接口，也不要给评论添加或删除 reaction；最终答案直接用纯文本交给 bridge。',
  );
  parts.push('');
  parts.push(
    '回复要求：直接用纯文本，不要 markdown（不要 ** __ # - * > ` 之类的标记），不要代码块；不要输出内部思考、内部分析、读取步骤、工具调用过程或工具日志。若用户要求解释依据，只说明用户可见的依据和结论。云文档评论框不渲染 markdown，会原样显示这些符号。',
  );
  return parts.join('\n');
}

function commentReadInstruction(target: ResolvedTarget): string {
  if (target.fileType === 'doc' || target.fileType === 'docx') {
    return (
      '读取文档内容：优先使用当前 docs v2 读取命令：\n' +
      `  \`lark-cli docs +fetch --api-version v2 --doc ${target.fileToken} --doc-format markdown\`\n` +
      '如果本机 lark-cli 不支持上述参数，不要在同一错误上反复重试；使用当前可用的等价读取命令读取同一 file_token。'
    );
  }
  if (target.fileType === 'sheet') {
    return '读取表格内容：这是 sheet 类型，不要使用 docs +fetch。请按当前可用的表格读取工具或本机 lark-cli 支持的表格读取命令读取同一 file_token；如果命令参数不兼容，不要在同一错误上反复重试。';
  }
  return '读取文件内容：这是 file 类型，不要使用 docs +fetch。请按当前可用的云空间文件工具或本机 lark-cli 支持的文件读取/下载命令处理同一 file_token；如果命令参数不兼容，不要在同一错误上反复重试。';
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
