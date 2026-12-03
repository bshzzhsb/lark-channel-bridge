import { type AgentAvailability, AgentPreflightError, checkAgentVersion } from '@/agent/preflight';
import { type HeadlessAgentKind, localAgents } from '@/config/agent-kinds';

const requiredHelp = {
  doubao: ['-p -', '--output-format', 'stream-json', '--resume'],
  agy: ['--input-format', '--output-format', 'stream-json', '--conversation'],
} satisfies Record<HeadlessAgentKind, string[]>;

export async function checkHeadlessAvailability(kind: HeadlessAgentKind, binary: string): Promise<AgentAvailability> {
  const base = { agentId: kind, agentName: localAgents[kind].displayName, command: binary, binaryPath: binary };
  try {
    const version = await checkAgentVersion(base);
    const args = ['--help'];
    const help = await checkAgentVersion({ ...base, args, fullOutput: true });
    if (!requiredHelp[kind].every((flag) => help.includes(flag))) {
      throw new AgentPreflightError({ ...base, args, code: 'agent-capability-unsupported' });
    }
    return { ok: true, version };
  } catch (err) {
    if (err instanceof AgentPreflightError) return { ok: false, error: err, diagnostic: err.diagnostic };
    throw err;
  }
}
