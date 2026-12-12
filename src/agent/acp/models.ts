import type { Wire } from '../transport';
import type { AgentModel } from '../types';
import { findConfigOption, flattenConfigChoices, getConfigValues, setConfigOption } from './config';
import type { AcpSession } from './types';

export function parseAcpModels(state: Wire): AgentModel[] {
  const model = findConfigOption(state, 'model');
  const list = flattenConfigChoices(model);
  const effort = findConfigOption(state, 'thought_level');

  // 推理档位只描述当前模型，切换模型后需要重新读取。
  return (list.length ? list : (state.models?.availableModels ?? [])).map((m: Wire) => {
    const id = m.value ?? m.modelId;
    const active = id === (model?.currentValue ?? state.models?.currentModelId);

    return {
      id,
      name: m.name ?? id,
      description: m.description,
      isDefault: active,
      ...(active && effort
        ? { reasoningEfforts: getConfigValues(effort), defaultReasoningEffort: effort.currentValue }
        : {}),
    };
  });
}

// 部分 Agent 在 session/new 返回后才推送模型。没有目录时仍允许使用默认模型。
export async function waitForModels(session: AcpSession) {
  if (parseAcpModels(session.state).length) return;

  const { rpc } = session;
  if (rpc.closed) throw Error('Agent connection closed');

  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(resolve, 5000);
      rpc.onClose = reject;
      session.onConfigUpdate = () => {
        if (parseAcpModels(session.state).length) resolve();
      };
    });
  } finally {
    clearTimeout(timer);
    rpc.onClose = undefined;
    session.onConfigUpdate = undefined;
  }
}

// 仅在探测会话中切换候选模型，保留原始列表里的默认模型标记。
export async function discoverModels(session: AcpSession, candidate?: string) {
  await waitForModels(session);
  const { state } = session;
  const models = parseAcpModels(state);
  const selected = models.find((model) => model.id === candidate);
  if (!selected || selected.isDefault) return models;

  await setConfigOption(session, 'model', candidate);
  const effort = findConfigOption(state, 'thought_level');
  if (effort) {
    selected.reasoningEfforts = getConfigValues(effort);
    selected.defaultReasoningEffort = effort.currentValue;
  }

  return models;
}
