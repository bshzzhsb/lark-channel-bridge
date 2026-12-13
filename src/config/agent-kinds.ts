export const localAgents = {
  claude: { displayName: 'Claude Code', binary: 'claude', binaryEnv: 'LARK_CHANNEL_CLAUDE_BIN' },
  codex: { displayName: 'Codex CLI', binary: 'codex', binaryEnv: 'LARK_CHANNEL_CODEX_BIN' },
  trae: { displayName: 'TRAE CLI', binary: 'traecli', binaryEnv: 'LARK_CHANNEL_TRAE_BIN' },
  doubao: { displayName: 'Doubao CLI', binary: 'doubao', binaryEnv: 'LARK_CHANNEL_DOUBAO_BIN' },
  agy: { displayName: 'Antigravity CLI', binary: 'agy', binaryEnv: 'LARK_CHANNEL_AGY_BIN' },
} as const;

export type AgentKind = keyof typeof localAgents;
export type AcpAgentKind = 'trae' | 'doubao' | 'agy';
export const agentKinds = Object.keys(localAgents) as AgentKind[];

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && Object.hasOwn(localAgents, value);
}

export function isAcpAgentKind(value: AgentKind): value is AcpAgentKind {
  return value === 'trae' || value === 'doubao' || value === 'agy';
}

// 同样使用 ACP 的 TRAE 支持沙箱，不能按协议统一要求 full。
export function requiresFullAccess(value: AgentKind): value is 'agy' | 'doubao' {
  return value === 'doubao' || value === 'agy';
}

export function localAgentCommand(kind: AgentKind): string {
  const { binary, binaryEnv } = localAgents[kind];
  return process.env[binaryEnv] ?? binary;
}
