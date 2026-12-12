import type { AgentKind } from '@/config/profile/schema';

/** Legacy value kept for existing config files; new forms use an empty input. */
export const DEFAULT_MODEL = 'default';

/** Use the agent default when the model is empty or explicitly reset. */
export function isDefaultModel(value: string | undefined): boolean {
  return (value?.trim() || DEFAULT_MODEL) === DEFAULT_MODEL;
}

/** Trim a user-entered model name while preserving the legacy default sentinel. */
export function normalizeModelSelection(_agentKind: AgentKind, value: string | undefined): string {
  const normalized = value?.trim();
  return normalized || DEFAULT_MODEL;
}

/** 使用默认模型时省略协议中的模型字段。 */
export function resolveModelArg(agentKind: AgentKind, value: string | undefined): string | undefined {
  const normalized = normalizeModelSelection(agentKind, value);
  return normalized === DEFAULT_MODEL ? undefined : normalized;
}

/** Display a stored model name or the default-selection label. */
export function modelLabel(agentKind: AgentKind, value: string | undefined): string {
  return resolveModelArg(agentKind, value) ?? '跟随 CLI 默认（不指定）';
}
