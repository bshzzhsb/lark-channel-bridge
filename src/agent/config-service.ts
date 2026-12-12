import { statSync } from 'node:fs';

import { type MutableProfileState, profileAppPaths } from '@/config/config-ops';
import { createRuntimeAgent } from '@/runtime/agent-runtime';

import { resolveModelArg } from './models';
import type { AgentAdapter, AgentDiscovery } from './types';

const cache = new Map<
  string,
  { expires: number; data?: AgentDiscovery; pending?: Promise<AgentDiscovery> }
>();

export async function discoverAgent(
  state: MutableProfileState,
  model?: string,
  refresh = false,
  agent?: AgentAdapter,
  purpose: 'display' | 'validate' = 'display',
) {
  const p = state.profileConfig;
  const cwd = p.workspaces.default;
  if (!cwd) throw Error('请先设置工作目录');

  // 工作区、权限和 CLI 版本都会影响模型的可选档位。
  const binary =
    p.agentKind === 'claude' ? process.env.LARK_CHANNEL_CLAUDE_BIN : p[p.agentKind]?.binaryPath;
  const key = JSON.stringify([
    binary && statSync(binary, { throwIfNoEntry: false })?.mtimeMs,
    state.configPath,
    state.profile,
    p.agentKind,
    cwd,
    p.agentKind === 'claude' ? process.env.LARK_CHANNEL_CLAUDE_BIN : p[p.agentKind],
    p.permissions,
    model,
  ]);

  // 手动刷新跳过缓存，但仍与正在进行的查询共用一次探测。
  const entry = cache.get(key) ?? { expires: 0 };
  if (!entry.pending) {
    if (!refresh && entry.data && entry.expires > Date.now()) return entry.data;

    const adapter = agent ?? createRuntimeAgent(p, profileAppPaths(state));
    if (!adapter.discover) throw Error('无法获取模型列表');

    cache.set(key, entry);
    if (cache.size > 128) cache.delete(cache.keys().next().value!);

    // 并发调用共享原始查询，展示和保存分别处理失败。
    entry.pending = adapter
      .discover(cwd, model)
      .then((data) => {
        entry.data = data;
        entry.expires = Date.now() + 300000;
        return data;
      })
      .catch((error) => {
        entry.expires = 0;
        throw error;
      })
      .finally(() => {
        entry.pending = undefined;
      });
  }

  try {
    return await entry.pending;
  } catch (error) {
    if (purpose === 'display' && entry.data)
      return { ...entry.data, warning: '缓存数据 · ' + String(error) };
    throw error;
  }
}

export function selection(
  state: MutableProfileState,
  model: string | undefined,
  effort: unknown,
  options: unknown,
) {
  const prefs = state.cfg.preferences;
  const changed = model !== resolveModelArg(state.profileConfig.agentKind, prefs?.model);

  // 局部保存只继承同一模型的设置，换模型时清除未重新指定的档位。
  if (effort === undefined && !changed) effort = prefs?.reasoningEffort;
  if (options === undefined && !changed) options = prefs?.agentOptions;

  if (effort != null && (typeof effort !== 'string' || !/^[-.\w]{0,64}$/.test(effort)))
    throw Error('无效的推理强度');
  if (
    options != null &&
    (typeof options !== 'object' ||
      Array.isArray(options) ||
      Object.entries(options).some(
        ([k, v]) => k !== 'speed' || typeof v !== 'string' || !/^[-.\w]{1,64}$/.test(v),
      ))
  )
    throw Error('无效的模型选项');

  return {
    reasoningEffort: typeof effort === 'string' && effort && effort !== 'default' ? effort : undefined,
    agentOptions:
      options && Object.keys(options).length ? (options as Record<string, string>) : undefined,
  };
}

export async function validateSelection(
  state: MutableProfileState,
  prefs: { model?: string; reasoningEffort?: string; agentOptions?: Record<string, string> },
  agent?: AgentAdapter,
) {
  const old = state.cfg.preferences;

  // 保存无关偏好时不启动 CLI，避免登录异常阻塞其他设置。
  if (!prefs.reasoningEffort && !prefs.agentOptions?.speed) return;
  if (
    resolveModelArg(state.profileConfig.agentKind, old?.model) === prefs.model &&
    old?.reasoningEffort === prefs.reasoningEffort &&
    old?.agentOptions?.speed === prefs.agentOptions?.speed
  )
    return;

  const data = await discoverAgent(state, prefs.model, false, agent, 'validate');
  const m = data.models.find((v) => (prefs.model ? v.id === prefs.model : v.isDefault));
  if (prefs.reasoningEffort && !m?.reasoningEfforts?.includes(prefs.reasoningEffort))
    throw Error('当前模型不支持所选推理强度，请刷新模型配置');
  if (
    prefs.agentOptions?.speed &&
    !data.options.find((o) => o.id === 'speed')?.values.includes(prefs.agentOptions.speed)
  )
    throw Error('当前模型不支持该速度');
}
