import { readFile } from 'node:fs/promises';

import { isAgentKind } from './agent-kinds';
import { type AgentKind } from './profile/schema';

interface RegistryFile {
  entries?: RegistryEntry[];
}

interface RegistryEntry {
  id?: unknown;
  pid?: unknown;
  appId?: unknown;
  tenant?: unknown;
  profileName?: unknown;
  agentKind?: unknown;
  configPath?: unknown;
  startedAt?: unknown;
  version?: unknown;
  botName?: unknown;
}

export interface ActiveBridgeMigrationProcess {
  id?: string;
  pid: number;
  appId?: string;
  tenant?: string;
  profileName?: string;
  agentKind?: AgentKind;
  configPath?: string;
  startedAt?: string;
  version?: string;
  botName?: string;
}

export class ActiveBridgeMigrationConflictError extends Error {
  constructor(readonly processes: ActiveBridgeMigrationProcess[]) {
    super(`active bridge process blocks v2 migration: ${formatActiveProcesses(processes)}`);
    this.name = 'ActiveBridgeMigrationConflictError';
  }
}

export async function assertNoActiveOldProcesses(registryFiles: string[]): Promise<void> {
  const active: ActiveBridgeMigrationProcess[] = [];
  for (const path of registryFiles) {
    active.push(...(await activeOldProcessesInFile(path)));
  }
  const unique = uniqueActiveProcesses(active);
  if (unique.length > 0) {
    throw new ActiveBridgeMigrationConflictError(unique);
  }
}

async function activeOldProcessesInFile(path: string): Promise<ActiveBridgeMigrationProcess[]> {
  let registry: RegistryFile;
  try {
    registry = JSON.parse(await readFile(path, 'utf8')) as RegistryFile;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }

  const active: ActiveBridgeMigrationProcess[] = [];
  for (const entry of registry.entries ?? []) {
    if (typeof entry.pid !== 'number') continue;
    if (entry.pid === process.pid) continue;
    if (isAlive(entry.pid)) {
      active.push(activeProcessFromRegistryEntry(entry));
    }
  }
  return active;
}

function activeProcessFromRegistryEntry(entry: RegistryEntry): ActiveBridgeMigrationProcess {
  const active: ActiveBridgeMigrationProcess = { pid: entry.pid as number };
  if (typeof entry.id === 'string') active.id = entry.id;
  if (typeof entry.appId === 'string') active.appId = entry.appId;
  if (typeof entry.tenant === 'string') active.tenant = entry.tenant;
  if (typeof entry.profileName === 'string') active.profileName = entry.profileName;
  if (isAgentKind(entry.agentKind)) active.agentKind = entry.agentKind;
  if (typeof entry.configPath === 'string') active.configPath = entry.configPath;
  if (typeof entry.startedAt === 'string') active.startedAt = entry.startedAt;
  if (typeof entry.version === 'string') active.version = entry.version;
  if (typeof entry.botName === 'string') active.botName = entry.botName;
  return active;
}

function uniqueActiveProcesses(
  processes: ActiveBridgeMigrationProcess[],
): ActiveBridgeMigrationProcess[] {
  const seen = new Set<string>();
  const unique: ActiveBridgeMigrationProcess[] = [];
  for (const active of processes) {
    const key = `${active.pid}:${active.id ?? ''}:${active.configPath ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(active);
  }
  return unique;
}

function formatActiveProcesses(processes: ActiveBridgeMigrationProcess[]): string {
  return processes
    .map((active) => {
      const id = active.id ? ` id ${active.id}` : '';
      const app = active.appId ? ` app ${active.appId}` : '';
      return `pid ${active.pid}${id}${app}`;
    })
    .join(', ');
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
