import { resolveAppPaths } from '@/config/app-paths';
import type { AgentKind } from '@/config/profile-schema';
import {
  loadRootConfig,
  saveRootConfig,
  withConfigFileLock,
  writeActiveProfile,
} from '@/config/profile-store';
import { listAllProfiles } from '@/runtime/profile-discovery';
import type { ProcessEntry } from '@/runtime/registry';

import { HttpError } from './http';

export interface ProfileSummary {
  name: string;
  agentKind: AgentKind;
  active: boolean;
  /** Whether this profile has a live process in the current state root. */
  running: boolean;
}

export interface BotSummary {
  id: string;
  profileName: string;
  agentKind: AgentKind;
  botName?: string;
  appId?: string;
  pid: number;
  version: string;
  startedAt?: string;
  uptimeMs: number;
}

/** Online channels across the current state root. */
export function listBots(entries: ProcessEntry[], now: number): BotSummary[] {
  return entries.map((entry) => ({
    id: entry.id,
    profileName: entry.profileName,
    agentKind: entry.agentKind,
    botName: entry.botName,
    appId: entry.appId,
    pid: entry.pid,
    version: entry.version,
    startedAt: entry.startedAt,
    uptimeMs: Math.max(0, now - Date.parse(entry.startedAt)) || 0,
  }));
}

export async function listProfiles(entries: ProcessEntry[], rootDir?: string): Promise<ProfileSummary[]> {
  const profiles = await listAllProfiles(rootDir).catch(() => []);
  const online = new Set(entries.map((entry) => entry.profileName));
  return profiles.map((p) => ({
    name: p.name,
    agentKind: p.agentKind,
    active: p.active,
    running: online.has(p.name),
  }));
}

/** Switch the active profile (disk metadata only; does not stop/start channels). */
export async function activateProfile(
  name: string,
  rootDir?: string,
): Promise<{ ok: true; active: string }> {
  const appPaths = resolveAppPaths({ rootDir });
  await withConfigFileLock(appPaths.configFile, async () => {
    const root = await loadRootConfig(appPaths.configFile);
    if (!root?.profiles[name]) throw new HttpError(404, `profile not found: ${name}`);
    root.activeProfile = name;
    await saveRootConfig(root, appPaths.configFile);
  });
  await writeActiveProfile(appPaths.rootDir, name);
  return { ok: true, active: name };
}
