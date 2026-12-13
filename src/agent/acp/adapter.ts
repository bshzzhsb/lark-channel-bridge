import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { type AcpAgentKind, localAgents, requiresFullAccess } from '@/config/agent-kinds';
import type { NativePermissionMode } from '@/config/permissions';
import { mergeProcessEnv } from '@/platform/spawn';

import { prefixBridgeSystemPrompt } from '../bridge-system-prompt';
import { buildLarkChannelEnv, type LarkChannelEnvContext } from '../lark-channel-env';
import { withTraeLoginHint } from '../trae/diagnostics';
import { Rpc, runTurn, type Wire } from '../transport';
import type { AgentAdapter, AgentBotIdentity, AgentDiscovery, AgentRunOptions } from '../types';
import { describeCapabilities, findConfigOption, setConfigOption } from './config';
import { createSessionHandler, emitPromptResult } from './events';
import { discoverModels, parseAcpModels, waitForModels } from './models';
import { checkAcpAvailability } from './preflight';
import type { AcpSession } from './types';

interface Options {
  binary: string;
  permissionMode?: NativePermissionMode;
  larkChannel?: LarkChannelEnvContext;
  sandbox?: AgentRunOptions['sandbox'];
  stopGraceMs?: number;
}

export class AcpAdapter implements AgentAdapter {
  readonly displayName: string;
  private identity?: AgentBotIdentity;
  private sessions = new Map<string, AcpSession>();

  constructor(
    readonly id: AcpAgentKind,
    private options: Options,
  ) {
    this.displayName = localAgents[id].displayName;
  }

  setBotIdentity(i: AgentBotIdentity) {
    this.identity = i;
  }

  checkAvailability() {
    return checkAcpAvailability(this.id, this.options.binary);
  }

  async isAvailable() {
    return (await this.checkAvailability()).ok;
  }

  async prepareRun(opts?: AgentRunOptions) {
    if (opts?.threadId && this.sessions.has(opts.threadId)) return;

    const check = await this.checkAvailability();
    if (!check.ok) throw check.error;
  }

  private env() {
    return mergeProcessEnv(process.env, buildLarkChannelEnv(this.options.larkChannel));
  }

  private sessionKey(cwd: string, opts: Partial<AgentRunOptions>) {
    const sandbox = opts.sandbox ?? this.options.sandbox ?? 'danger-full-access';
    return JSON.stringify([cwd, sandbox, opts.model, opts.reasoningEffort, opts.agentOptions?.speed]);
  }

  private async open(
    cwd: string,
    opts: Partial<AgentRunOptions>,
    signal?: AbortSignal,
  ): Promise<AcpSession> {
    const sandbox = opts.sandbox ?? this.options.sandbox ?? 'danger-full-access';
    if (requiresFullAccess(this.id) && sandbox !== 'danger-full-access')
      throw Error(this.displayName + ' requires full access');

    const args = this.id === 'agy' ? ['acp'] : ['acp', 'serve'];
    if (this.id === 'trae') args.push('-c', 'sandbox_mode=' + JSON.stringify(sandbox));
    if (this.id === 'doubao') {
      if (this.options.permissionMode && opts.prompt !== undefined)
        args.push('--permission-mode', this.options.permissionMode);
      if (opts.model) args.push('--model', opts.model);
      if (opts.reasoningEffort) args.push('--effort', opts.reasoningEffort);
    }

    const rpc = new Rpc(this.options.binary, args, cwd, this.env(), true);
    const abort = () => rpc.close();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();

      const init = await rpc.call('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'lark-channel-bridge', version: '1' },
      });
      const caps = init.agentCapabilities ?? {};
      if (init.protocolVersion !== 1) throw Error('ACP v1 required');

      // 恢复旧会话时优先用 resume，其次用 load，不能静默创建新会话。
      const method = !opts.threadId
        ? 'session/new'
        : caps.sessionCapabilities?.resume
          ? 'session/resume'
          : caps.loadSession
            ? 'session/load'
            : '';
      if (!method) throw Error('无法恢复此会话，请使用 /new');

      // 会话 ID 尚未确定时只暂存配置快照，避免重放历史消息。
      const earlyConfigs = new Map<string, Wire[]>();
      rpc.onMessage = async (name, params) => {
        if (name === 'session/update' && params.update?.sessionUpdate === 'config_option_update')
          earlyConfigs.set(params.sessionId, params.update.configOptions);
      };

      const state = await rpc.call(method, { cwd, mcpServers: [], sessionId: opts.threadId });
      const id = state.sessionId ?? opts.threadId;
      if (opts.threadId && id !== opts.threadId) throw Error('会话 ID 不一致，请使用 /new');
      if (!id) throw Error('Missing ACP session ID');

      const early = earlyConfigs.get(id);
      if (early && !parseAcpModels(state).length && parseAcpModels({ configOptions: early }).length)
        state.configOptions = early;

      const session: AcpSession = {
        kind: this.id,
        rpc,
        id,
        caps,
        state,
        key: this.sessionKey(cwd, opts),
      };

      // 恢复完成后再注册事件处理，避免把历史消息当成本轮输出。
      rpc.onMessage = createSessionHandler(session, sandbox);

      return session;
    } catch (e) {
      rpc.close();
      if (this.id === 'trae') throw Error(withTraeLoginHint(String(e)));
      if (this.id === 'doubao') throw Error(String(e) + ' 请检查 doubao login 和安全存储');
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async discover(cwd: string, model?: string): Promise<AgentDiscovery> {
    // 独立探测会话不发送提示词，也不修改正在进行的对话。
    const session = await this.open(cwd, {});
    try {
      const models = await discoverModels(session, model);
      return describeCapabilities(models, session);
    } finally {
      session.rpc.close();
    }
  }

  run(opts: AgentRunOptions) {
    if (requiresFullAccess(this.id) && opts.sandbox !== 'danger-full-access')
      throw Error(this.displayName + ' requires full access');

    return runTurn(opts, async (turn) => {
      const cwd = opts.cwd!;
      let cached = opts.threadId ? this.sessions.get(opts.threadId) : undefined;
      if (cached?.turn) throw Error('会话正在运行');

      // 工作目录、权限或模型配置变化后，旧连接不能直接复用。
      const key = this.sessionKey(cwd, opts);
      if (cached && (cached.key !== key || cached.rpc.closed)) {
        if (!cached.rpc.closed && !cached.caps.loadSession && !cached.caps.sessionCapabilities?.resume)
          throw Error('请 /new 后应用新配置');

        this.release(cached);
        cached = undefined;
      }

      const active = cached ?? (await this.open(cwd, opts, turn.signal));
      const { rpc, id, caps, state } = active;
      clearTimeout(active.timer);
      this.sessions.set(id, active);
      active.turn = turn;

      // 先请求 Agent 取消本轮，超过宽限时间再关闭连接。
      let timer: NodeJS.Timeout | undefined;
      const abort = () => {
        rpc.notify('session/cancel', { sessionId: id });
        timer = setTimeout(() => rpc.close(), opts.stopGraceMs ?? 3000);
      };
      turn.signal.addEventListener('abort', abort, { once: true });

      try {
        turn.signal.throwIfAborted();

        // 先切模型，再设置该模型支持的推理档位和速度。
        if (opts.model || opts.reasoningEffort || opts.agentOptions?.speed) await waitForModels(active);
        turn.signal.throwIfAborted();
        await setConfigOption(active, 'model', opts.model);
        await setConfigOption(active, 'thought_level', opts.reasoningEffort);
        await setConfigOption(active, 'speed', opts.agentOptions?.speed);

        // 切换模型可能刷新会话配置，最后应用审批模式。
        if (this.id === 'agy') await setConfigOption(active, 'mode', this.options.permissionMode);

        const prompt: Wire[] = [
          { type: 'text', text: prefixBridgeSystemPrompt(opts.prompt, this.identity) },
        ];
        for (const path of opts.images ?? []) {
          if (!caps.promptCapabilities?.image) throw Error('当前 Agent 不支持图片');
          prompt.push({
            type: 'image',
            data: await readFile(path, 'base64'),
            mimeType: 'image/' + extname(path).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg'),
          });
        }

        // 读取图片期间可能收到取消请求，提交前再检查一次。
        turn.signal.throwIfAborted();
        turn.emit({
          type: 'system',
          threadId: id,
          cwd,
          model: findConfigOption(state, 'model')?.currentValue ?? opts.model,
        });

        // 生成耗时由运行层的空闲超时控制，关闭普通 RPC 请求超时。
        const result = await rpc.call('session/prompt', { sessionId: id, prompt }, 0);
        emitPromptResult(turn, id, result);
      } catch (e) {
        this.release(active);
        throw e;
      } finally {
        clearTimeout(timer);
        turn.signal.removeEventListener('abort', abort);
        active.turn = undefined;

        // 只回收能恢复的空闲会话，其他会话依赖当前进程保存上下文。
        if (!rpc.closed && (caps.loadSession || caps.sessionCapabilities?.resume))
          active.timer = setTimeout(() => this.release(active), 900000).unref();
      }
    });
  }

  private release(session: AcpSession) {
    clearTimeout(session.timer);
    session.rpc.close();
    if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
  }

  releaseSession(id: string) {
    const session = this.sessions.get(id);
    if (session) this.release(session);
  }

  async dispose() {
    for (const session of this.sessions.values()) this.release(session);
  }
}
