import { type Options, query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { buildBridgeSystemPrompt } from '@/agent/bridge-system-prompt';
import { buildLarkChannelEnv, type LarkChannelEnvContext } from '@/agent/lark-channel-env';
import { type AgentAvailability, checkAgentAvailability } from '@/agent/preflight';
import {
  type AgentAdapter,
  type AgentBotIdentity,
  type AgentRun,
  type AgentRunOptions,
  CLAUDE_DEFAULT_PERMISSION_MODE,
} from '@/agent/types';
import { mergeProcessEnv } from '@/platform/spawn';

import { runTurn } from '../transport';
import type { AgentDiscovery } from '../types';
import { createEventTranslator } from './events';
import { discoverClaudeModels } from './models';

export interface ClaudeAdapterOptions {
  binary?: string;
  larkChannel?: LarkChannelEnvContext;
}

export class ClaudeAdapter implements AgentAdapter {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';

  private readonly binary: string;
  private readonly larkChannel: LarkChannelEnvContext | undefined;
  private botIdentity: AgentBotIdentity | undefined;

  constructor(opts: ClaudeAdapterOptions = {}) {
    this.binary = opts.binary ?? process.env.LARK_CHANNEL_CLAUDE_BIN ?? 'claude';
    this.larkChannel = opts.larkChannel;
  }

  setBotIdentity(identity: AgentBotIdentity): void {
    this.botIdentity = identity;
  }

  async isAvailable(): Promise<boolean> {
    return (await this.checkAvailability()).ok;
  }

  async checkAvailability(): Promise<AgentAvailability> {
    return checkAgentAvailability({
      agentId: 'claude',
      agentName: 'Claude Code',
      command: this.binary,
      binaryPath: this.binary,
    });
  }

  private settings(cwd: string): Options {
    return {
      cwd,
      pathToClaudeCodeExecutable: this.binary,
      env: mergeProcessEnv(process.env, buildLarkChannelEnv(this.larkChannel)),
      settingSources: ['user', 'project', 'local'],
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: buildBridgeSystemPrompt(this.botIdentity),
      },
    };
  }

  async discover(cwd: string): Promise<AgentDiscovery> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);

    // 探测时不提交用户消息，读取 SDK 初始化返回的模型目录。
    const q = query({
      prompt: stream(controller.signal),
      options: { ...this.settings(cwd), abortController: controller },
    });

    try {
      return await discoverClaudeModels(q);
    } finally {
      clearTimeout(timer);
      controller.abort();
      q.close();
    }
  }

  run(opts: AgentRunOptions): AgentRun {
    return runTurn(opts, async (turn) => {
      const controller = new AbortController();
      const permissionMode = opts.permissionMode ?? CLAUDE_DEFAULT_PERMISSION_MODE;
      turn.signal.throwIfAborted();

      // 按回合创建 Query，通过 resume 续接原会话，让本轮使用最新配置。
      const q = query({
        prompt: stream(controller.signal, opts.prompt, opts.images),
        options: {
          ...this.settings(opts.cwd!),
          model: opts.model,
          effort: opts.reasoningEffort as Options['effort'],
          resume: opts.sessionId,
          permissionMode,
          allowDangerouslySkipPermissions: permissionMode === 'bypassPermissions',
          abortController: controller,
          includePartialMessages: true,
          canUseTool: async (name, input) =>
            permissionMode !== 'plan' && (await turn.approve(JSON.stringify({ name, input })))
              ? { behavior: 'allow', updatedInput: input }
              : { behavior: 'deny', message: 'Request denied' },
        },
      });

      const abort = () => {
        void q.interrupt().catch(() => {});
        controller.abort();
      };
      turn.signal.addEventListener('abort', abort, { once: true });

      const translate = createEventTranslator();
      try {
        for await (const msg of q) {
          for (const event of translate(msg)) turn.emit(event);
          if (msg.type === 'result') return;
        }

        throw Error('Claude SDK closed without result');
      } finally {
        turn.signal.removeEventListener('abort', abort);
        controller.abort();
        q.close();
      }
    });
  }
}

async function* stream(
  signal: AbortSignal,
  prompt?: string,
  images: readonly string[] = [],
): AsyncGenerator<SDKUserMessage> {
  if (prompt !== undefined) {
    const content: (
      | { type: 'text'; text: string }
      | {
          type: 'image';
          source: {
            type: 'base64';
            media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
            data: string;
          };
        }
    )[] = [{ type: 'text', text: prompt }];

    const formats = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    } as const;

    for (const path of images) {
      const mime = formats[extname(path).toLowerCase() as keyof typeof formats];
      if (!mime) throw Error('Unsupported image format');
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: mime, data: await readFile(path, 'base64') },
      });
    }

    yield { type: 'user', message: { role: 'user', content }, session_id: '', parent_tool_use_id: null };
  }

  // 保持流式输入通道打开，直到模型查询或本轮对话完成后由调用方关闭。
  if (!signal.aborted)
    await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
}
