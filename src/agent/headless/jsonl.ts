import type { JsonlTranslator } from '@/agent/exec-jsonl';
import type { AgentEvent } from '@/agent/types';
import { type HeadlessAgentKind, localAgents } from '@/config/agent-kinds';
import { redactDiagnosticText } from '@/core/logger';

export class HeadlessJsonlTranslator implements JsonlTranslator {
  private threadId: string | undefined;
  private terminal = false;
  private textSinceTool = '';
  private readonly doubaoBlocks = new Map<string, string>();
  private readonly agyTools = new Set<string>();

  constructor(private readonly kind: HeadlessAgentKind, private readonly resumeId?: string) {}

  terminalEmitted(): boolean { return this.terminal; }

  translate(raw: unknown): AgentEvent[] {
    if (this.terminal) return [];
    const event = record(raw);
    return this.kind === 'doubao' ? this.translateDoubao(event) : this.translateAgy(event);
  }

  finish(reason: 'failed' | 'interrupted' | 'timeout' = 'failed'): AgentEvent[] {
    if (reason === 'failed') return this.fail('CLI 在返回任务结果前退出。');
    if (this.terminal) return [];
    this.terminal = true;
    return [{ type: 'done', threadId: this.threadId, terminationReason: reason }];
  }

  fail(message: string): AgentEvent[] {
    if (this.terminal) return [];
    this.terminal = true;
    return [{
      type: 'error',
      message: formatHeadlessError(this.kind, message, Boolean(this.resumeId)),
      terminationReason: 'failed',
    }];
  }

  private identify(threadId: string | undefined, cwd?: string, model?: string): AgentEvent[] {
    if (!threadId || threadId === this.threadId) return [];
    if (this.resumeId && threadId !== this.resumeId) return this.fail('CLI 返回了不同的会话 ID。请使用 `/new` 开始新会话。');
    if (this.threadId) return this.fail('CLI 在同一轮任务中更换了会话 ID。');
    this.threadId = threadId;
    return [{ type: 'system', threadId, cwd, model }];
  }

  private text(delta: string): AgentEvent[] {
    if (!delta) return [];
    this.textSinceTool += delta;
    return [{ type: 'text', delta }];
  }

  private complete(threadId: string | undefined, response: string | undefined, usage: unknown): AgentEvent[] {
    const events = this.identify(threadId);
    if (this.terminal) return events;
    if (!this.threadId) return this.fail('CLI 未返回会话 ID。');
    if (response?.startsWith(this.textSinceTool)) {
      events.push(...this.text(response.slice(this.textSinceTool.length)));
    }
    if (usage && typeof usage === 'object') {
      const tokens = record(usage);
      events.push({
        type: 'usage',
        inputTokens: number(tokens.input_tokens),
        outputTokens: number(tokens.output_tokens),
        cachedInputTokens: number(tokens.cache_read_tokens ?? tokens.cache_read_input_tokens),
        reasoningOutputTokens: number(tokens.thinking_tokens),
      });
    }
    this.terminal = true;
    events.push({ type: 'done', threadId: this.threadId, terminationReason: 'normal' });
    return events;
  }

  private translateDoubao(event: Record<string, unknown>): AgentEvent[] {
    const id = string(event.session_id);
    if (event.type === 'system' && event.subtype === 'init') {
      return this.identify(id, string(event.cwd), string(event.model));
    }
    if (event.type === 'stream_event') {
      const update = record(event.event);
      if (update.type !== 'content_block_delta') return [];
      const delta = record(update.delta);
      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        return [{ type: 'thinking', delta: delta.thinking }];
      }
      const content = string(delta.text);
      if (delta.type !== 'text_delta' || !content) return [];
      const key = `${string(event.message_id) ?? ''}:${number(update.index) ?? 0}`;
      this.doubaoBlocks.set(key, (this.doubaoBlocks.get(key) ?? '') + content);
      return this.text(content);
    }
    if (event.type === 'assistant' || event.type === 'user') {
      const message = record(event.message);
      if (!Array.isArray(message.content)) return [];
      return message.content.flatMap((block, index) =>
        this.translateDoubaoBlock(record(block), `${string(message.id) ?? ''}:${index}`));
    }
    if (event.type !== 'result') return [];
    const result = record(event.result);
    if (event.subtype !== 'success' || event.is_error === true) {
      return this.fail(outputText(result.content ?? event.error ?? event.result) || string(event.subtype) || '任务执行失败。');
    }
    return this.complete(id, string(result.content ?? event.result), event.usage);
  }

  private translateDoubaoBlock(block: Record<string, unknown>, key: string): AgentEvent[] {
    if (block.type === 'text' && typeof block.text === 'string') {
      const streamed = this.doubaoBlocks.get(key) ?? '';
      this.doubaoBlocks.set(key, block.text);
      return block.text.startsWith(streamed) ? this.text(block.text.slice(streamed.length)) : [];
    }
    if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
      this.textSinceTool = '';
      return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
    }
    if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
      this.textSinceTool = '';
      return [{ type: 'tool_result', id: block.tool_use_id, output: outputText(block.content), isError: block.is_error === true }];
    }
    return [];
  }

  private translateAgy(event: Record<string, unknown>): AgentEvent[] {
    if (event.event === 'init') {
      const init = record(event.init);
      return this.identify(string(event.conversation_id), string(init.cwd), string(init.model));
    }
    if (event.event === 'result') {
      const result = record(event.result);
      if (result.status !== 'SUCCESS') return this.fail(string(result.error) || '任务执行失败。');
      return this.complete(string(result.conversation_id), string(result.response), result.usage);
    }
    if (event.event !== 'step_update') return [];
    const step = record(event.step_update);
    const id = string(step.conversation_id);
    if (id && this.threadId && id !== this.threadId) return [];
    if (step.step_type === 'agent_response') return this.text(string(step.text_delta) ?? '');
    if (step.step_type !== 'tool' || typeof step.step_index !== 'number') return [];
    const info = record(step.tool_info);
    const name = string(info.name ?? step.tool_name);
    if (!name) return [];
    const toolId = String(step.step_index);
    const events: AgentEvent[] = [];
    if (!this.agyTools.has(toolId)) {
      this.agyTools.add(toolId);
      events.push({ type: 'tool_use', id: toolId, name, input: info.parameters });
    }
    if (step.state === 'DONE') {
      events.push({ type: 'tool_result', id: toolId, output: outputText(info.error ?? info.output), isError: Boolean(info.error) });
    }
    if (events.length) this.textSinceTool = '';
    return events;
  }
}

export function formatHeadlessError(kind: HeadlessAgentKind, message: string, resuming: boolean): string {
  const safe = redactDiagnosticText(message).trim().slice(0, 500);
  if (/eligibility check failed|not eligible/i.test(safe)) return safe;
  if (/未登录|请先登录|尚未登录|登录状态失效|not logged in|not authenticated|unauthenticated|(?:sign|log) in|login required|authentication failed/i.test(safe)) {
    const login = kind === 'doubao' ? 'doubao login' : 'agy';
    return `请在终端运行 \`${login}\` 完成 ${localAgents[kind].displayName} 登录后重试。`;
  }
  if (resuming && /(?:session|conversation).*(?:not found|invalid|expired|does not exist)|(?:not found|invalid|expired).*(?:session|conversation)|会话.*(?:不存在|失效|找不到|过期)/i.test(safe)) {
    return 'CLI 无法恢复原会话。请使用 `/new` 开始新会话。';
  }
  if (/审批|需要确认|权限被拒绝|approval|permission (?:denied|required)|requires? (?:confirmation|permission)/i.test(safe)) {
    return `CLI 在后台无法完成工具审批。请在终端查看 ${localAgents[kind].displayName} 的审批规则后重试。`;
  }
  return safe || `${localAgents[kind].displayName} 执行失败。`;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const text = value.map((block) => string(record(block).text) ?? '').filter(Boolean);
    if (text.length) return text.join('\n');
  }
  return value == null ? '' : JSON.stringify(value);
}
