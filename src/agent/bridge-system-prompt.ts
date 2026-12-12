import { renderPrompt } from '@/prompts/render';
import system from '@/prompts/system.json';

import type { AgentBotIdentity } from './types';

export const BRIDGE_SYSTEM_PROMPT = system.rules.join('\n\n');

export function buildBridgeSystemPrompt(identity: AgentBotIdentity | undefined): string {
  if (!identity?.openId) return BRIDGE_SYSTEM_PROMPT;

  // 只传递身份字段，避免名称里的换行改变系统指令结构。
  const { openId, name } = identity;
  const bot = renderPrompt(system.identity, { identity: JSON.stringify({ openId, name }) });
  return [BRIDGE_SYSTEM_PROMPT, bot].join('\n\n');
}

export function prefixBridgeSystemPrompt(
  prompt: string,
  identity: AgentBotIdentity | undefined,
): string {
  return renderPrompt(system.acp, { system: buildBridgeSystemPrompt(identity), message: prompt });
}
