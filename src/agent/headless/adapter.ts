import { runJsonlProcess } from '@/agent/exec-jsonl';
import { buildLarkChannelEnv, type LarkChannelEnvContext } from '@/agent/lark-channel-env';
import type { AgentAvailability } from '@/agent/preflight';
import type { AgentAdapter, AgentBotIdentity, AgentRun, AgentRunOptions } from '@/agent/types';
import { type HeadlessAgentKind, localAgents } from '@/config/agent-kinds';
import { mergeProcessEnv } from '@/platform/spawn';

import { formatHeadlessError, HeadlessJsonlTranslator } from './jsonl';
import { checkHeadlessAvailability } from './preflight';

export interface HeadlessAdapterOptions {
  binary: string;
  larkChannel?: LarkChannelEnvContext;
}

export class HeadlessAdapter implements AgentAdapter {
  readonly displayName: string;
  private botIdentity: AgentBotIdentity | undefined;

  constructor(readonly id: HeadlessAgentKind, private readonly options: HeadlessAdapterOptions) {
    this.displayName = localAgents[id].displayName;
  }

  setBotIdentity(identity: AgentBotIdentity): void { this.botIdentity = identity; }

  async isAvailable(): Promise<boolean> { return (await this.checkAvailability()).ok; }

  checkAvailability(): Promise<AgentAvailability> { return checkHeadlessAvailability(this.id, this.options.binary); }

  run(opts: AgentRunOptions): AgentRun {
    if (!opts.cwd) throw new Error(`cwd is required for ${this.displayName}`);
    if (opts.sandbox !== 'danger-full-access') {
      throw new Error(`${this.displayName} requires full access to run through the bridge`);
    }
    const formatError = (message: string) => formatHeadlessError(this.id, message, Boolean(opts.threadId));
    const model = opts.model ? ['--model', opts.model] : [];
    const doubao = this.id === 'doubao';
    const args = doubao
      ? ['-C', opts.cwd, '--output-format', 'stream-json', ...model,
          ...(opts.threadId ? ['--resume', opts.threadId] : []), '-p', '-']
      : ['--input-format', 'stream-json', '--output-format', 'stream-json', ...model,
          ...(opts.threadId ? ['--conversation', opts.threadId] : [])];

    return runJsonlProcess({
      binary: this.options.binary,
      args,
      env: mergeProcessEnv(process.env, buildLarkChannelEnv(this.options.larkChannel)),
      opts,
      translator: new HeadlessJsonlTranslator(this.id, opts.threadId),
      agentName: this.displayName,
      botIdentity: this.botIdentity,
      verifyExitBeforeDone: true,
      stopWindowsProcessTree: true,
      logStderr: !doubao,
      formatError,
      ...(!doubao ? { encodeStdin: encodeAgyPrompt } : {}),
    });
  }
}

function encodeAgyPrompt(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n`;
}
