import type { Query } from '@anthropic-ai/claude-agent-sdk';

import type { AgentDiscovery } from '../types';

// 推理档位由 SDK 针对每个模型分别声明。
export async function discoverClaudeModels(
  query: Pick<Query, 'supportedModels'>,
): Promise<AgentDiscovery> {
  const models = (await query.supportedModels()).map((m) => ({
    id: m.value,
    name: m.displayName,
    description: m.description,
    reasoningEfforts: m.supportedEffortLevels,
    isDefault: m.value === 'default',
  }));
  return {
    protocol: 'claude-sdk',
    models,
    options: [],
    sessionList: true,
    sessionResume: true,
    sessionFork: true,
    imageInput: true,
  };
}
