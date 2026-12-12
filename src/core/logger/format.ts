import type { Level, LogContext, LogFields } from './types';

/**
 * Stdout is for humans tailing the terminal. Only these noisy-but-meaningful
 * events bubble up; everything else lives in the JSON log file.
 *
 * Add `phase.event` keys here to surface a new line, but keep the list
 * short — every entry adds noise.
 */
export const STDOUT_INFO_ALLOWLIST = new Set<string>([
  'ws.connected',
  'ws.reconnecting',
  'ws.reconnected',
  'intake.enter',
  'intake.command',
  'run.started',
  'run.completed',
  'run.failed',
  'cot.created',
  'cot.completed',
  'outbound.sent',
  'outbound.markdown-stream-fallback',
  'card.final',
]);

export function formatStdout(
  level: Level,
  phase: string,
  event: string,
  ctx: LogContext,
  fields: LogFields,
): string {
  // Friendly shapes for the few events users actually see.
  if (phase === 'ws') {
    if (event === 'connected') {
      const bot = fields.bot ?? '-';
      const appId = fields.appId ? ` (${fields.appId})` : '';
      const agent = fields.agent ?? '-';
      const proc = fields.procId ? `  进程: ${fields.procId}` : '';
      return `✓ 已连接  bot: ${bot}${appId}  agent: ${agent}${proc}`;
    }
    if (event === 'reconnecting') return '↻ 正在重连…';
    if (event === 'reconnected') return '✓ 已重连';
    if (event === 'fail') return `✗ WS 错误: ${fields.err ?? ''}`;
  }
  if (phase === 'intake' && event === 'enter') {
    const c = ctx.chatId ? ctx.chatId.slice(-6) : '-';
    const mode = fields.chatMode ?? fields.chatType ?? '?';
    const scope = shortId(fields.scope);
    const sender = fields.sender ?? '-';
    const msg = shortId(ctx.msgId ?? fields.msgId ?? fields._msgId);
    const preview = fields.preview ?? '';
    return `▸ ${mode}/${c} scope=${scope} sender=${sender} msg=${msg}: ${preview}`;
  }
  if (phase === 'intake' && event === 'command') {
    const scope = shortId(fields.scope);
    return `  ↳ command scope=${scope}`;
  }
  if (phase === 'run' && event === 'started') {
    const scope = shortId(fields.scope);
    return `  ▶ run start scope=${scope} run=${shortId(fields.runId)} queue=${fields.queueWaitMs ?? 0}ms`;
  }
  if (phase === 'run' && (event === 'completed' || event === 'failed')) {
    const result = event === 'failed' ? 'failed' : (fields.result ?? 'done');
    const mark = event === 'failed' ? '✗' : result === 'interrupted' ? '⏹' : '✓';
    const scope = shortId(fields.scope);
    const duration = formatDurationMs(fields.durationMs);
    return `  ${mark} run ${result} scope=${scope} run=${shortId(fields.runId)}${duration ? ` duration=${duration}` : ''}`;
  }
  if (phase === 'cot' && event === 'created') {
    return `  ◇ cot created message=${shortId(fields.messageId)} cot=${shortId(fields.cotId)}`;
  }
  if (phase === 'cot' && event === 'completed') {
    return `  ◇ cot completed cot=${shortId(fields.cotId)} reason=${fields.reason ?? '-'}`;
  }
  if (phase === 'outbound' && event === 'markdown-stream-fallback') {
    return `  ⚠ markdown stream fallback: ${fields.err ?? ''}`;
  }
  if (phase === 'outbound' && event === 'sent') {
    const scope = shortId(fields.scope);
    const reply = fields.replyInThread === true ? 'thread' : 'reply';
    return `  ↗ sent ${fields.type ?? 'message'} scope=${scope} ${reply}=${shortId(fields.replyTo)} msg=${shortId(fields.messageId)}`;
  }
  if (phase === 'card' && event === 'final') {
    const c = ctx.chatId ? ctx.chatId.slice(-6) : '-';
    const t = fields.terminal;
    const mark = t === 'done' ? '✓' : t === 'interrupted' ? '⏹' : '✗';
    const scope = fields.scope ? shortId(fields.scope) : c;
    return `  ${mark} ${scope} ${t}`;
  }

  // Generic compact form for warns / errors / unmatched info.
  const ctxBits: string[] = [];
  if (ctx.traceId) ctxBits.push(`t=${ctx.traceId}`);
  if (ctx.chatId) ctxBits.push(`c=${ctx.chatId.slice(-6)}`);
  const ctxStr = ctxBits.length > 0 ? ` ${ctxBits.join(' ')}` : '';
  const summary = formatFields(fields);
  const tag = level === 'error' ? '✗' : level === 'warn' ? '⚠' : '·';
  return `${tag} [${phase}.${event}]${ctxStr}${summary ? ` ${summary}` : ''}`;
}

export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

export function formatLocalTimestamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}.${ms}${sign}${oh}:${om}`;
}

function shortId(value: unknown): string {
  if (value === undefined || value === null) return '-';
  const s = String(value);
  const last = s.includes(':') ? (s.split(':').at(-1) ?? s) : s;
  const bare = last.startsWith('...') ? last.slice(3) : last;
  return bare.length > 6 ? bare.slice(-6) : bare;
}

function formatDurationMs(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value < 1000) return `${value}ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest > 0 ? `${minutes}m${rest}s` : `${minutes}m`;
}

function formatFields(fields: LogFields): string {
  const keys = Object.keys(fields);
  if (keys.length === 0) return '';
  const parts: string[] = [];
  for (const k of keys) {
    const v = fields[k];
    if (v === undefined || v === null) continue;
    if (k === 'stack') continue; // skip in stdout, kept in JSON
    if (typeof v === 'string') {
      parts.push(`${k}=${v.length > 80 ? `${v.slice(0, 80)}…` : v}`);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      parts.push(`${k}=${v}`);
    } else {
      try {
        const s = JSON.stringify(v);
        parts.push(`${k}=${s.length > 80 ? `${s.slice(0, 80)}…` : s}`);
      } catch {
        parts.push(`${k}=?`);
      }
    }
  }
  return parts.join(' ');
}
