import type { Rpc, Wire } from '../transport';
import type { AgentDiscovery, AgentModel } from '../types';

function parseModel(model: Wire): AgentModel {
  const id = model.model ?? model.id;
  return {
    id,
    name: model.displayName ?? id,
    description: model.description,
    isDefault: model.isDefault,
    reasoningEfforts: model.supportedReasoningEfforts?.map((effort: Wire) => effort.reasoningEffort),
    defaultReasoningEffort: model.defaultReasoningEffort,
    supportsImage: model.inputModalities?.includes('image'),
  };
}

function speedTiers(model: Wire): string[] {
  // 兼容旧版字符串列表，默认档位由配置界面统一提供。
  const tiers = model.serviceTiers?.map((tier: Wire) => tier.id) ?? model.additionalSpeedTiers ?? [];
  return tiers.filter((value: string) => value !== 'default');
}

export async function discoverCodexModels(
  rpc: Pick<Rpc, 'call'>,
  candidate?: string,
): Promise<AgentDiscovery> {
  const models: AgentModel[] = [];
  let speeds: string[] = [];
  let cursor: string | undefined;

  // 拉取完整目录，只暴露所选模型或默认模型对应的服务档位。
  do {
    const page = await rpc.call('model/list', { cursor, includeHidden: false });
    for (const raw of page.data) {
      const model = parseModel(raw);
      models.push(model);
      if (candidate ? model.id === candidate : model.isDefault) speeds = speedTiers(raw);
    }
    cursor = page.nextCursor;
  } while (cursor);

  // 额度接口依赖账号类型，查询失败不影响模型选择。
  const quota = await rpc.call('account/rateLimits/read', {}, 4000).catch(() => undefined);
  return {
    protocol: 'codex-app-server',
    models,
    sessionResume: true,
    sessionList: true,
    sessionFork: true,
    imageInput: models.some((model) => model.supportsImage),
    accountQuota: quota?.rateLimits,
    options: speeds.length ? [{ id: 'speed', name: '服务档位', values: speeds }] : [],
  };
}
