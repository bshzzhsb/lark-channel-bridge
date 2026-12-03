import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { checkHeadlessAvailability } from '@/agent/headless/preflight';
import { AgentPreflightError } from '@/agent/preflight';
import { checkTraeAvailability } from '@/agent/trae/preflight';
import { type HeadlessAgentKind, isHeadlessAgentKind, localAgentCommand, localAgents } from '@/config/agent-kinds';
import { type AgentKind, createDefaultProfileConfig, type HeadlessAgentConfig, type ProfileConfig } from '@/config/profile-schema';
import type { AppConfig } from '@/config/schema';
import { resolveWorkingDirectory } from '@/policy/workspace';

import { resolveExecutablePath } from './agent-detection';

export interface BootstrapProfileInput {
  agentKind: AgentKind;
  accounts: AppConfig['accounts'];
  preferences?: AppConfig['preferences'];
  secrets?: AppConfig['secrets'];
  workspace?: string;
  defaultWorkspace?: string;
  codexBinaryPath?: string;
  traeBinaryPath?: string;
  profileDir?: string;
}

export async function createBootstrapProfileConfig(
  input: BootstrapProfileInput,
): Promise<ProfileConfig> {
  const { agentKind } = input;
  const workspace = input.workspace
    ? await resolveBootstrapWorkspace(input.workspace)
    : input.defaultWorkspace
      ? await ensureManagedDefaultWorkspace(input.defaultWorkspace)
      : undefined;
  const codex =
    agentKind === 'codex'
      ? await createBootstrapCodexConfig(input.codexBinaryPath)
      : undefined;
  const trae = agentKind === 'trae'
    ? await createBootstrapTraeConfig(input.traeBinaryPath) : undefined;
  const profile = createDefaultProfileConfig({
    agentKind,
    accounts: input.accounts,
    preferences: input.preferences,
    secrets: input.secrets,
    ...(codex ? { codex } : {}),
    ...(trae ? { trae } : {}),
    ...(isHeadlessAgentKind(agentKind)
      ? { [agentKind]: await createBootstrapHeadlessConfig(agentKind) }
      : {}),
  });
  if (workspace) {
    profile.workspaces = {
      ...profile.workspaces,
      default: workspace,
    };
  }
  if (input.profileDir && profile.codex?.inheritCodexHome === false) {
    await mkdir(join(input.profileDir, 'codex-home'), { recursive: true });
  }
  return profile;
}

export async function resolveBootstrapWorkspace(workspace: string): Promise<string> {
  const resolved = await resolveWorkingDirectory(workspace);
  if (!resolved.ok) throw new Error(resolved.userVisible);
  return resolved.cwdRealpath;
}

async function ensureManagedDefaultWorkspace(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  return realpath(path);
}

export async function createBootstrapCodexConfig(binaryPath: string | undefined) {
  const command = binaryPath ?? process.env.LARK_CHANNEL_CODEX_BIN ?? 'codex';
  let resolvedBinary: string;
  try {
    resolvedBinary = await resolveExecutablePath(command);
  } catch (err) {
    const errno = (err as NodeJS.ErrnoException).code;
    throw new AgentPreflightError({
      code: bootstrapBinaryErrorCode(errno),
      agentId: 'codex',
      agentName: 'Codex CLI',
      command,
      binaryPath: command,
      errno,
    });
  }
  return { binaryPath: resolvedBinary };
}

function bootstrapBinaryErrorCode(errno: string | undefined) {
  if (errno === 'EACCES' || errno === 'EPERM') return 'agent-binary-not-executable';
  if (errno === 'ELOOP' || errno === 'ENOTDIR' || errno === 'EINVAL') {
    return 'agent-binary-resolve-failed';
  }
  return 'agent-binary-not-found';
}

export async function createBootstrapTraeConfig(binaryPath: string | undefined) {
  const command = binaryPath ?? process.env.LARK_CHANNEL_TRAE_BIN ?? 'traecli';
  let resolvedBinary: string;
  try {
    resolvedBinary = await resolveExecutablePath(command);
  } catch (err) {
    const errno = (err as NodeJS.ErrnoException).code;
    throw new AgentPreflightError({
      code: bootstrapBinaryErrorCode(errno),
      agentId: 'trae', agentName: 'TRAE CLI', command, binaryPath: command, errno,
    });
  }
  const availability = await checkTraeAvailability(resolvedBinary);
  if (!availability.ok) throw availability.error;
  return { binaryPath: resolvedBinary };
}

async function createBootstrapHeadlessConfig(kind: HeadlessAgentKind): Promise<HeadlessAgentConfig> {
  const command = localAgentCommand(kind);
  let binaryPath: string;
  try {
    binaryPath = await resolveExecutablePath(command);
  } catch (err) {
    const errno = (err as NodeJS.ErrnoException).code;
    throw new AgentPreflightError({
      code: bootstrapBinaryErrorCode(errno), agentId: kind, agentName: localAgents[kind].displayName,
      command, binaryPath: command, errno,
    });
  }
  const availability = await checkHeadlessAvailability(kind, binaryPath);
  if (!availability.ok) throw availability.error;
  return { binaryPath };
}
