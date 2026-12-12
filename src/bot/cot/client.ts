import type { TenantBrand } from '@/config/schema';
import { redactDiagnosticText } from '@/core/logger';

import type { CotEvent, CotRef } from './types';

const ENDPOINTS: Record<TenantBrand, string> = {
  feishu: 'https://open.feishu.cn',
  lark: 'https://open.larksuite.com',
};

// Bounds every CoT HTTP call. Without it a hung message_cot endpoint pins
// start() — which runs before any agent event is drained and before the
// plain-reply fallback — to undici's ~300s default.
const COT_REQUEST_TIMEOUT_MS = 15_000;

const MAX_EVENTS_PER_UPDATE = 50;

interface CotResponse extends Record<string, unknown> {
  code?: number;
  msg?: string;
  data?: Record<string, unknown>;
  error?: {
    log_id?: string;
    field_violations?: Array<{ field?: string }>;
  };
}

async function readCotResponse(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: CotResponse = {};

  // 网关可能返回 HTML 或纯文本，保留 HTTP 状态，避免把原始响应写入日志。
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      body = parsed as CotResponse;
    } catch {
      if (response.ok) throw new Error('Invalid COT response');
    }
  }
  if (response.ok && (body.code === undefined || body.code === 0)) return body.data ?? body;

  const details = [response.ok ? 'COT API failed' : `COT HTTP ${response.status}`];
  if (typeof body.code === 'number') details.push(`code=${body.code}`);
  const logId = body.error?.log_id ?? response.headers.get('x-tt-logid');
  if (typeof logId === 'string' && /^[\w-]{1,128}$/.test(logId)) details.push(`logId=${logId}`);

  // 只记录校验字段名，飞书返回的 value 可能包含用户文本或工具参数。
  const violations = body.error?.field_violations;
  if (Array.isArray(violations)) {
    const fields = violations
      .map((v) => v?.field)
      .filter((f) => typeof f === 'string' && /^[\w.\[\]-]{1,120}$/.test(f));
    if (fields.length) details.push(`fields=${fields.slice(0, 5).join(',')}`);
  }
  if (typeof body.msg === 'string') details.push(`msg=${redactDiagnosticText(body.msg).slice(0, 240)}`);
  throw new Error(details.join(' '));
}

export class CotClient {
  private readonly baseUrl: string;
  private readonly appId: string;
  private readonly appSecret: string;
  private token: string | undefined;
  private tokenExpiresAt = 0;

  constructor(opts: { tenant: TenantBrand; appId: string; appSecret: string }) {
    this.baseUrl = ENDPOINTS[opts.tenant];
    this.appId = opts.appId;
    this.appSecret = opts.appSecret;
  }

  async tenantToken(): Promise<string> {
    const now = Date.now();
    if (this.token && this.tokenExpiresAt - now > 60_000) return this.token;
    const resp = await fetch(`${this.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
      signal: AbortSignal.timeout(COT_REQUEST_TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`tenant token HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (data.code !== 0 || !data.tenant_access_token) {
      throw new Error(`tenant token failed: code=${data.code ?? '?'} msg=${data.msg ?? '<no msg>'}`);
    }
    this.token = data.tenant_access_token;
    const expireSeconds = typeof data.expire === 'number' ? data.expire : 7200;
    this.tokenExpiresAt = now + Math.max(60, expireSeconds - 60) * 1000;
    return this.token;
  }

  async request(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    const token = await this.tenantToken();
    const resp = await fetch(`${this.baseUrl}${path}`, {
      signal: AbortSignal.timeout(COT_REQUEST_TIMEOUT_MS),
      ...init,
      headers: {
        'Content-Type': 'application/json;charset=utf-8',
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    });
    return readCotResponse(resp);
  }

  async create(
    chatId: string,
    originMessageId?: string,
    replyInThread = false,
  ): Promise<Record<string, unknown>> {
    // message_cot is addressed to the chat. The origin identifies the
    // message being answered, and reply_in_thread selects topic placement.
    return this.request('/open-apis/im/v1/message_cot?receive_id_type=chat_id', {
      method: 'POST',
      body: JSON.stringify({
        receive_id: chatId,
        ...(originMessageId ? { origin_message_id: originMessageId } : {}),
        reply_in_thread: replyInThread,
      }),
    });
  }

  async update(ref: CotRef, events: readonly CotEvent[]): Promise<void> {
    // 节流窗口内可能累积大量分片和工具事件，按顺序逐批追加，避免整批被拒。
    for (let offset = 0; offset < events.length; offset += MAX_EVENTS_PER_UPDATE) {
      const batch = events.slice(offset, offset + MAX_EVENTS_PER_UPDATE);
      const body = JSON.stringify({
        cot_id: ref.cotId,
        message_id: ref.messageId,
        events: batch,
      });

      try {
        await this.request('/open-apis/im/v1/message_cot', { method: 'PUT', body });
      } catch (cause) {
        // 追加请求可能已在服务端生效，不能重放已发送的批次。
        const message = cause instanceof Error ? cause.message : String(cause);
        const number = offset / MAX_EVENTS_PER_UPDATE + 1;
        const types = [...new Set(batch.map((event) => event.event_type))].join(',');
        throw new Error(
          `${message} batch=${number} events=${batch.length} bytes=${Buffer.byteLength(body)} types=${types}`,
          { cause },
        );
      }
    }
  }

  async complete(ref: CotRef, reason: string): Promise<void> {
    const cotId = encodeURIComponent(ref.cotId);
    const messageId = encodeURIComponent(ref.messageId);
    await this.request(
      `/open-apis/im/v1/message_cot/complete/${cotId}?message_id=${messageId}&reason=${reason}`,
      {
        method: 'POST',
        body: '',
      },
    );
  }
}
