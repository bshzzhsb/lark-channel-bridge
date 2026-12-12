import * as lockfile from 'proper-lockfile';

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { isAgentKind } from '@/config/agent-kinds';
import { writeFileAtomic } from '@/platform/atomic-write';

import type { ProcessEntry } from './registry';

interface RegistryFile {
  entries: ProcessEntry[];
}

const EMPTY: RegistryFile = { entries: [] };

function isValidEntry(e: unknown): e is ProcessEntry {
  if (!e || typeof e !== 'object') return false;
  const x = e as Record<string, unknown>;
  return (
    typeof x.id === 'string' &&
    typeof x.pid === 'number' &&
    typeof x.appId === 'string' &&
    (x.tenant === 'feishu' || x.tenant === 'lark') &&
    typeof x.profileName === 'string' &&
    isAgentKind(x.agentKind) &&
    typeof x.configPath === 'string' &&
    typeof x.startedAt === 'string' &&
    typeof x.version === 'string'
  );
}

export async function writeAtomic(entries: ProcessEntry[], path: string): Promise<void> {
  const body = `${JSON.stringify({ entries } satisfies RegistryFile, null, 2)}\n`;
  await writeFileAtomic(path, body, { mode: 0o600 });
}

export function writeAtomicSync(entries: ProcessEntry[], path: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  const body = `${JSON.stringify({ entries } satisfies RegistryFile, null, 2)}\n`;
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeFileSync(fd, body, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  fsyncDirSync(dirname(path));
}

export async function withRegistryFileLock<T>(registryFile: string, fn: () => Promise<T>): Promise<T> {
  await ensureRegistryFile(registryFile);
  const release = await lockfile.lock(registryFile, {
    realpath: false,
    stale: 30_000,
    update: 10_000,
    retries: { retries: 8, minTimeout: 20, maxTimeout: 200 },
  });
  try {
    return await fn();
  } finally {
    await release();
  }
}

export function withRegistryFileLockSync<T>(registryFile: string, fn: () => T): T {
  ensureRegistryFileSync(registryFile);
  const release = lockfile.lockSync(registryFile, {
    realpath: false,
    stale: 30_000,
    update: 10_000,
  });
  try {
    return fn();
  } finally {
    release();
  }
}

async function ensureRegistryFile(registryFile: string): Promise<void> {
  await mkdir(dirname(registryFile), { recursive: true });
  const legacy = legacyRegistryFile(registryFile);
  const initial = legacy ? (readRegistryFile(legacy) ?? EMPTY) : EMPTY;
  try {
    await writeFile(registryFile, `${JSON.stringify(initial, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

function ensureRegistryFileSync(registryFile: string): void {
  mkdirSync(dirname(registryFile), { recursive: true });
  const legacy = legacyRegistryFile(registryFile);
  const initial = legacy ? (readRegistryFile(legacy) ?? EMPTY) : EMPTY;
  try {
    writeFileSync(registryFile, `${JSON.stringify(initial, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}

export function readRaw(path: string): RegistryFile {
  const preferred = readRegistryFile(path);
  if (preferred) return preferred;
  const legacy = legacyRegistryFile(path);
  if (legacy && legacy !== path) {
    return readRegistryFile(legacy) ?? { entries: [] };
  }
  return { entries: [] };
}

function readRegistryFile(path: string): RegistryFile | undefined {
  try {
    const text = readFileSync(path, 'utf8');
    const parsed = JSON.parse(text) as Partial<RegistryFile>;
    if (!parsed || !Array.isArray(parsed.entries)) return { entries: [] };
    return { entries: parsed.entries.filter(isValidEntry) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return { entries: [] };
  }
}

function legacyRegistryFile(path: string): string | undefined {
  if (basename(path) !== 'processes.json') return undefined;
  const parent = dirname(path);
  if (basename(parent) !== 'registry') return undefined;
  const legacy = join(dirname(parent), 'processes.json');
  return existsSync(path) ? undefined : legacy;
}

function fsyncDirSync(path: string): void {
  try {
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Directory fsync is best-effort across platforms.
  }
}
