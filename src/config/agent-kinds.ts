export const localAgents = {
  claude: { displayName: 'Claude Code', binary: 'claude', binaryEnv: 'LARK_CHANNEL_CLAUDE_BIN' },
  codex: { displayName: 'Codex CLI', binary: 'codex', binaryEnv: 'LARK_CHANNEL_CODEX_BIN' },
  trae: { displayName: 'TRAE CLI', binary: 'traecli', binaryEnv: 'LARK_CHANNEL_TRAE_BIN' },
  doubao: { displayName: 'Doubao CLI', binary: 'doubao', binaryEnv: 'LARK_CHANNEL_DOUBAO_BIN' },
  agy: { displayName: 'Antigravity CLI', binary: 'agy', binaryEnv: 'LARK_CHANNEL_AGY_BIN' },
} as const;

export type AgentKind = keyof typeof localAgents;
export type HeadlessAgentKind = 'doubao' | 'agy';
export const agentKinds = Object.keys(localAgents) as AgentKind[];

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && Object.hasOwn(localAgents, value);
}

export function isHeadlessAgentKind(value: AgentKind): value is HeadlessAgentKind {
  return value === 'doubao' || value === 'agy';
}

export function localAgentCommand(kind: AgentKind): string {
  const { binary, binaryEnv } = localAgents[kind];
  return process.env[binaryEnv] ?? binary;
}
