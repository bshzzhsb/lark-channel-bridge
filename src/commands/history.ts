import { localAgents } from '@/config/agent-kinds';
import { profileAppPaths } from '@/config/config-ops';
import type { ProfileConfig } from '@/config/profile/schema';
import { log } from '@/core/logger';
import { listClaudeSessions, type SessionSummary } from '@/session/history/claude';
import { listCodexThreadHistory } from '@/session/history/codex';
import { listTraeThreadHistory } from '@/session/history/trae';
import type { ThreadHistoryEntry } from '@/session/history/types';

import type { CommandContext } from './types';

export async function listClaudeResumeHistory(
  ctx: CommandContext,
  cwd: string,
  limit: number,
): Promise<SessionSummary[]> {
  if (ctx.claudeHistoryProvider) return ctx.claudeHistoryProvider(cwd, limit);
  return listClaudeSessions(cwd, limit);
}

export async function listThreadResumeHistory(
  ctx: CommandContext,
  cwd: string,
  limit: number,
): Promise<ThreadHistoryEntry[]> {
  const profile = ctx.controls.profileConfig;
  if (profile.agentKind === 'trae') {
    if (!profile.trae?.binaryPath) return [];
    try {
      return await (ctx.traeHistoryProvider ?? listTraeThreadHistory)({
        binary: profile.trae.binaryPath,
        cwd,
        limit,
      });
    } catch (err) {
      log.warn('session', 'trae-history-failed', {
        message: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }
  if (profile.agentKind !== 'codex') return [];
  const codex = profile.codex;
  const binary = codex?.binaryPath;
  if (!binary) return [];

  const provider = ctx.codexHistoryProvider ?? listCodexThreadHistory;
  try {
    return await provider({
      binary,
      cwd,
      limit,
      profileStateDir: profileAppPaths(ctx.controls).profileDir,
      ...(codex.codexHome ? { codexHome: codex.codexHome } : {}),
      ...(codex.inheritCodexHome !== undefined ? { inheritCodexHome: codex.inheritCodexHome } : {}),
    });
  } catch (err) {
    log.warn('session', 'codex-history-failed', {
      message: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

export function threadSessionLabel(profile: ProfileConfig): string {
  const kind = profile.agentKind;
  if (kind === 'trae') return 'TRAE CLI thread';
  if (kind === 'codex') return 'Codex thread';
  return `${localAgents[kind].displayName} 会话`;
}
