import { type AcpAgentKind, localAgents } from '@/config/agent-kinds';

import { type AgentAvailability, AgentPreflightError, checkAgentVersion } from '../preflight';

export async function checkAcpAvailability(
  kind: AcpAgentKind,
  binary: string,
): Promise<AgentAvailability> {
  const base = {
    agentId: kind,
    agentName: localAgents[kind].displayName,
    command: binary,
    binaryPath: binary,
  };

  try {
    const version = await checkAgentVersion(base);

    // 旧版 CoCo 也可能占用 traecli 命令名，先确认版本标识。
    if (kind === 'trae' && !/^traecli\s+\d+\.\d+/i.test(version))
      throw new AgentPreflightError({ ...base, code: 'agent-capability-unsupported' });

    // TRAE 需要确认 serve 支持 stdio，其他 CLI 从顶层帮助判断是否提供 ACP。
    const args = kind === 'trae' ? ['acp', 'serve', '--help'] : ['--help'];
    const help = await checkAgentVersion({ ...base, args, fullOutput: true });
    const supported =
      kind === 'trae' ? help.includes('acp') && /stdio/i.test(help) : /\bacp\b/i.test(help);
    if (!supported)
      throw new AgentPreflightError({ ...base, args, code: 'agent-capability-unsupported' });

    return { ok: true, version };
  } catch (err) {
    if (err instanceof AgentPreflightError) return { ok: false, error: err, diagnostic: err.diagnostic };
    throw err;
  }
}
