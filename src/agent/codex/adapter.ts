import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { buildLarkChannelEnv, type LarkChannelEnvContext } from '@/agent/lark-channel-env';
import { type AgentAvailability, checkAgentAvailability } from '@/agent/preflight';
import type { AgentAdapter, AgentBotIdentity, AgentRun, AgentRunOptions } from '@/agent/types';
import type { SandboxMode } from '@/config/profile/schema';
import { mergeProcessEnv } from '@/platform/spawn';
import { SpawnFailed } from '@/runtime/errors';

import { buildBridgeSystemPrompt } from '../bridge-system-prompt';
import { Rpc, runTurn, type Wire } from '../transport';
import type { AgentDiscovery } from '../types';
import { handleServerRequest, handleTurnCompleted, translateCodexNotification } from './events';
import { discoverCodexModels } from './models';

export interface CodexAdapterOptions {
  binary: string;
  profileStateDir: string;
  codexHome?: string;
  inheritCodexHome?: boolean;
  ignoreUserConfig?: boolean;
  ignoreRules?: boolean;
  sandbox?: SandboxMode;
  stopGraceMs?: number;
  larkChannel?: LarkChannelEnvContext;
}

export class CodexAdapter implements AgentAdapter {
  readonly id = 'codex';
  readonly displayName = 'Codex CLI';

  private readonly binary: string;
  private readonly profileStateDir: string;
  private readonly codexHome: string | undefined;
  private readonly inheritCodexHome: boolean;
  private readonly ignoreUserConfig: boolean;
  private readonly ignoreRules: boolean;
  private readonly sandbox: SandboxMode;
  private readonly defaultStopGraceMs: number;
  private readonly larkChannel: LarkChannelEnvContext | undefined;
  private botIdentity: AgentBotIdentity | undefined;

  constructor(opts: CodexAdapterOptions) {
    this.binary = opts.binary;
    this.profileStateDir = opts.profileStateDir;
    this.codexHome = opts.codexHome;
    this.inheritCodexHome = opts.inheritCodexHome !== false;
    this.ignoreUserConfig = opts.ignoreUserConfig === true;
    this.ignoreRules = opts.ignoreRules !== false;
    this.sandbox = opts.sandbox ?? 'danger-full-access';
    this.defaultStopGraceMs = opts.stopGraceMs ?? 5000;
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
      agentId: 'codex',
      agentName: 'Codex CLI',
      command: this.binary,
      binaryPath: this.binary,
    });
  }

  async prepareRun(): Promise<void> {
    const availability = await this.checkAvailability();
    if (!availability.ok) {
      throw new SpawnFailed(
        'codex binary check failed',
        availability.error,
        availability.diagnostic.code,
        availability.diagnostic,
      );
    }
  }

  private connections = new Map<string, { rpc: Rpc; timer?: NodeJS.Timeout; busy: boolean }>();

  private async connect(cwd: string, signal?: AbortSignal) {
    const env = mergeProcessEnv(process.env, buildLarkChannelEnv(this.larkChannel));
    if (this.codexHome) env.CODEX_HOME = this.codexHome;
    else if (!this.inheritCodexHome) env.CODEX_HOME = join(this.profileStateDir, 'codex-home');

    // App Server 不支持旧版 exec 的忽略参数。发现冲突时停止启动，避免意外加载本地配置。
    const home = env.CODEX_HOME ?? join(homedir(), '.codex');
    if (this.ignoreUserConfig && existsSync(join(home, 'config.toml')))
      throw Error('app-server 无法忽略 config.toml，请使用独立 CODEX_HOME');

    if (this.ignoreRules) {
      const dirs = [home];
      for (let d = cwd; ; d = dirname(d)) {
        dirs.push(join(d, '.codex'));
        if (dirname(d) === d) break;
      }
      if (
        dirs.some(
          (d) =>
            existsSync(join(d, 'rules')) &&
            readdirSync(join(d, 'rules')).some((f) => f.endsWith('.rules')),
        )
      )
        throw Error(
          'app-server 无法忽略现有 .rules，请核对规则后显式设置 codex.ignoreRules=false 或使用独立 CODEX_HOME',
        );
    }

    const rpc = new Rpc(this.binary, ['app-server'], cwd, env);
    const abort = () => rpc.close();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();

      // 收到 initialize 的响应后再发 initialized，完成握手。
      await rpc.call('initialize', {
        clientInfo: { name: 'lark_channel_bridge', title: 'Lark Channel Bridge', version: '1' },
      });
      rpc.notify('initialized');
      return rpc;
    } catch (e) {
      rpc.close();
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async discover(cwd: string, model?: string): Promise<AgentDiscovery> {
    const rpc = await this.connect(cwd);
    try {
      return await discoverCodexModels(rpc, model);
    } finally {
      rpc.close();
    }
  }

  run(opts: AgentRunOptions): AgentRun {
    return runTurn(opts, async (turn) => {
      const cwd = opts.cwd!;
      const sandbox = opts.sandbox ?? this.sandbox;
      const key = JSON.stringify([cwd, sandbox, opts.model, opts.reasoningEffort]);

      // 一个连接只绑定一组回合回调。并发请求另开连接，防止事件串到其他会话。
      let conn = this.connections.get(key);
      if (!conn || conn.busy || conn.rpc.closed) {
        conn = { rpc: await this.connect(cwd, turn.signal), busy: true };
        if (!this.connections.get(key)?.busy) this.connections.set(key, conn);
      }

      conn.busy = true;
      clearTimeout(conn.timer);
      const { rpc } = conn;

      let threadId: string | undefined, turnId: string | undefined, timer: NodeJS.Timeout | undefined;

      // 拿到回合 ID 后才能精确中断，启动期间取消则关闭连接。
      const abort = () => {
        if (threadId && turnId)
          void rpc.call('turn/interrupt', { threadId, turnId }).catch(() => rpc.close());
        else rpc.close();
        timer = setTimeout(() => rpc.close(), opts.stopGraceMs ?? this.defaultStopGraceMs);
      };
      turn.signal.addEventListener('abort', abort, { once: true });
      try {
        turn.signal.throwIfAborted();

        const result = await rpc.call(opts.threadId ? 'thread/resume' : 'thread/start', {
          threadId: opts.threadId,
          cwd,
          sandbox,
          model: opts.model,
          approvalPolicy: 'on-request',
          developerInstructions: buildBridgeSystemPrompt(this.botIdentity),
          config: {
            'shell_environment_policy.inherit': 'all',
            model_reasoning_effort: opts.reasoningEffort,
          },
        });

        threadId = result.thread.id;
        if (!threadId || (opts.threadId && threadId !== opts.threadId)) {
          throw Error('Codex 会话 ID 不一致，请使用 /new');
        }
        turn.emit({ type: 'system', threadId, cwd, model: result.model });

        // 先安装通知处理器再发起回合。turn/start 只确认启动，turn/completed 才是终态。
        const completed = await new Promise<Wire>((resolve, reject) => {
          rpc.onClose = reject;
          rpc.onMessage = async (method, params, request) => {
            if (params.threadId !== threadId || (turnId && params.turnId && turnId !== params.turnId))
              return;

            // 请求需要回复服务端，通知只影响本地回合。
            if (request) return handleServerRequest(turn, method, params, sandbox);
            if (method === 'turn/completed') {
              resolve(params);
              return;
            }

            const event = translateCodexNotification(method, params);
            if (event) turn.emit(event);
          };

          void rpc
            .call('turn/start', {
              threadId,
              model: opts.model,
              effort: opts.reasoningEffort,
              serviceTier: opts.agentOptions?.speed,
              input: [
                { type: 'text', text: opts.prompt },
                ...(opts.images ?? []).map((path) => ({ type: 'localImage', path })),
              ],
            })
            .then((r) => {
              turnId = r.turn.id;
            })
            .catch(reject);
        });

        handleTurnCompleted(turn, completed);
      } catch (e) {
        rpc.close();
        throw e;
      } finally {
        rpc.onClose = undefined;
        rpc.onMessage = async () => undefined;
        turn.signal.removeEventListener('abort', abort);
        clearTimeout(timer);

        // 并发创建的临时连接用完即关，缓存中的连接留给下一轮。
        conn.busy = false;
        if (this.connections.get(key) !== conn) rpc.close();
        else
          conn.timer = setTimeout(() => {
            rpc.close();
            if (this.connections.get(key) === conn) this.connections.delete(key);
          }, 900000).unref();
      }
    });
  }

  async dispose() {
    for (const c of this.connections.values()) {
      clearTimeout(c.timer);
      c.rpc.close();
    }
    this.connections.clear();
  }
}
