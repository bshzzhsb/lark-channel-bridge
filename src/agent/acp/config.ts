import type { Wire } from '../transport';
import type { AgentDiscovery, AgentModel } from '../types';
import type { AcpSession } from './types';

export function findConfigOption(state: Wire, category: string): Wire | undefined {
  // 各 CLI 对同一类别可能使用不同的配置 ID，写入时仍需使用实际 ID。
  return state.configOptions?.find(
    (option: Wire) => option.category === category || option.id === category,
  );
}

export function flattenConfigChoices(option?: Wire): Wire[] {
  return (option?.options ?? []).flatMap((choice: Wire) => choice.options ?? [choice]);
}

export function getConfigValues(option?: Wire): string[] {
  return option?.type === 'boolean'
    ? ['true', 'false']
    : flattenConfigChoices(option).map((choice) => choice.value);
}

type ConfigSession = Pick<AcpSession, 'id' | 'state' | 'kind'> & {
  rpc: Pick<AcpSession['rpc'], 'call'>;
};

export async function setConfigOption(
  { rpc, id, state, kind }: ConfigSession,
  category: 'model' | 'thought_level' | 'speed' | 'mode',
  value?: string,
) {
  if (!value) return;

  const option = findConfigOption(state, category);
  const requested = option?.type === 'boolean' ? value === 'true' : value;
  if (option?.currentValue === requested) return;

  if (option) {
    const result = await rpc.call('session/set_config_option', {
      sessionId: id,
      configId: option.id,
      value: requested,
    });

    // 切换模型可能改变其他选项，使用服务端返回的完整配置校验结果。
    if (result.configOptions) state.configOptions = result.configOptions;
    if (findConfigOption(state, category)?.currentValue !== requested)
      throw Error('Agent 未接受配置 ' + category);
    return;
  }

  // 旧版 ACP 单独提供模型切换接口。豆包还可通过启动参数应用配置。
  if (category === 'model' && state.models) {
    await rpc.call('session/set_model', { sessionId: id, modelId: value });
    state.models.currentModelId = value;
  } else if (kind !== 'doubao') throw Error('不支持配置 ' + category);
}

// 会话和输入能力来自握手，速度选项取自当前模型的配置。
export function describeCapabilities(
  models: AgentModel[],
  session: Pick<AcpSession, 'state' | 'caps'>,
): AgentDiscovery {
  const caps = session.caps;
  const speed = findConfigOption(session.state, 'speed');
  const values = getConfigValues(speed);

  return {
    models,
    protocol: 'acp',
    options: speed && values.length ? [{ id: 'speed', name: speed.name, values }] : [],
    sessionResume: !!(caps?.loadSession || caps?.sessionCapabilities?.resume),
    sessionList: !!caps?.sessionCapabilities?.list,
    sessionFork: !!caps?.sessionCapabilities?.fork,
    imageInput: !!caps?.promptCapabilities?.image,
  };
}
