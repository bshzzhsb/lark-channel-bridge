import { resolveAppPaths } from '@/config/app-paths';
import { type MutableProfileState } from '@/config/config-ops';
import { loadRootConfig, runtimeProfileConfig } from '@/config/profile/store';

import { HttpError } from '../http';

/**
 * Build a disk-backed {@link MutableProfileState} for any profile (running or
 * not) from the shared root config. Lets the console read/edit non-hosting
 * profiles — writes land on disk and take effect when that profile next starts.
 */
export async function loadProfileState(profile: string, rootDir?: string): Promise<MutableProfileState> {
  const appPaths = resolveAppPaths({ rootDir, profile });
  const root = await loadRootConfig(appPaths.configFile);
  if (!root?.profiles[profile]) throw new HttpError(404, `profile not found: ${profile}`);
  return {
    configPath: appPaths.configFile,
    profile,
    cfg: runtimeProfileConfig(root, profile),
    profileConfig: root.profiles[profile]!,
  };
}
