import { spawnProcess } from '@/platform/spawn';

import {
  type AgentPreflightDiagnostic,
  AgentPreflightError,
  type AgentPreflightErrorCode,
  type LocalAgentId,
} from './preflight-diagnostics';

export {
  type LocalAgentId,
  type AgentPreflightErrorCode,
  type AgentPreflightDiagnostic,
  AgentPreflightError,
  formatAgentPreflightError,
  formatAgentPreflightDiagnostic,
  getAgentPreflightDiagnostic,
  isAgentPreflightDiagnostic,
} from './preflight-diagnostics';
export type AgentAvailability =
  | { ok: true; version?: string }
  | { ok: false; error: AgentPreflightError; diagnostic: AgentPreflightDiagnostic };

export interface CheckAgentVersionInput {
  agentId: LocalAgentId;
  agentName: string;
  command: string;
  binaryPath: string;
  realpath?: string;
  args?: readonly string[];
  timeoutMs?: number;
  fullOutput?: boolean;
}

export async function checkAgentAvailability(input: CheckAgentVersionInput): Promise<AgentAvailability> {
  try {
    return { ok: true, version: await checkAgentVersion(input) };
  } catch (err) {
    if (err instanceof AgentPreflightError) {
      return { ok: false, error: err, diagnostic: err.diagnostic };
    }
    throw err;
  }
}

export async function checkAgentVersion(input: CheckAgentVersionInput): Promise<string> {
  const args = input.args ?? ['--version'];
  const timeoutMs = input.timeoutMs ?? 5000;
  const executable = input.realpath ?? input.binaryPath;

  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    const base = (): Omit<AgentPreflightDiagnostic, 'code'> => ({
      agentId: input.agentId,
      agentName: input.agentName,
      command: input.command,
      binaryPath: input.binaryPath,
      ...(input.realpath ? { realpath: input.realpath } : {}),
      args,
      stdoutExcerpt: excerpt(stdout),
      stderrExcerpt: excerpt(stderr),
    });

    const child = (() => {
      try {
        return spawnProcess(executable, [...args], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        finish(() =>
          reject(
            new AgentPreflightError({
              ...base(),
              code: codeForSpawnError(err as NodeJS.ErrnoException),
              errno: (err as NodeJS.ErrnoException).code,
            }),
          ),
        );
        return undefined;
      }
    })();
    if (!child) return;

    timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(() =>
        reject(
          new AgentPreflightError({
            ...base(),
            code: 'agent-version-check-timeout',
            timeoutMs,
          }),
        ),
      );
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(0, 65536);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(0, 65536);
    });
    child.once('error', (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(
          new AgentPreflightError({
            ...base(),
            code: codeForSpawnError(err),
            errno: err.code,
          }),
        ),
      );
    });
    child.once('exit', (exitCode, signal) => {
      finish(() => {
        if (signal) {
          reject(
            new AgentPreflightError({
              ...base(),
              code: 'agent-version-check-signaled',
              exitCode,
              signal,
            }),
          );
          return;
        }
        if (exitCode !== 0) {
          reject(
            new AgentPreflightError({
              ...base(),
              code: 'agent-version-check-nonzero-exit',
              exitCode,
              signal,
            }),
          );
          return;
        }
        const version = (stdout.trim() || stderr.trim()).split('\n')[0]?.trim();
        if (!version) {
          reject(
            new AgentPreflightError({
              ...base(),
              code: 'agent-version-check-empty-output',
              exitCode,
              signal,
            }),
          );
          return;
        }
        resolve(input.fullOutput ? stdout.trim() || stderr.trim() : version);
      });
    });
  });
}

function codeForSpawnError(err: NodeJS.ErrnoException): AgentPreflightErrorCode {
  if (err.code === 'ENOENT') return 'agent-binary-not-found';
  if (err.code === 'EACCES' || err.code === 'EPERM') return 'agent-binary-not-executable';
  return 'agent-version-check-spawn-failed';
}

function excerpt(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 500) : undefined;
}
