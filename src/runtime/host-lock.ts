import * as lockfile from 'proper-lockfile';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Locks for the web console's lifetime and its start/stop commands.
 * Kept separate from the profile and app runtime locks.
 */
export interface HostLock {
  release(): Promise<void>;
}

/**
 * Acquire a console lock, returning `null` when another console process
 * or lifecycle command holds it.
 */
export async function acquireHostLock(target: string): Promise<HostLock | null> {
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, '', { flag: 'a', mode: 0o600 }).catch(() => {});
  try {
    const release = await lockfile.lock(target, {
      realpath: false,
      stale: 30_000,
      update: 10_000,
      retries: 0,
    });
    return { release: () => release() };
  } catch {
    return null;
  }
}
