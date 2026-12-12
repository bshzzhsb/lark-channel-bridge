import { dirname } from 'node:path';

import { detectInstalledAgents } from '@/agent/detection';
import { resolveAppPaths } from '@/config/app-paths';
import { supportsLegacyMigration } from '@/config/migrate-v2';
import {
  createDefaultProfileConfig,
  type CreateDefaultProfileConfigInput,
  type ProfileConfig,
} from '@/config/profile/schema';
import {
  agentKindFromString,
  createRootConfig,
  loadRootConfig,
  readActiveProfile,
  runtimeProfileConfig,
  saveRootConfig,
  writeActiveProfile,
} from '@/config/profile/store';
import { isComplete } from '@/config/schema';
import { loadConfig } from '@/config/store';
import { log } from '@/core/logger';
import {
  hasLegacyLarkCliSourceOverlay,
  recoverLegacyLarkCliSourceOverlay,
} from '@/lark-cli/legacy-source-overlay';

import {
  assertBootstrapAppMatchesExistingConfig,
  assertBootstrapAppMatchesExistingProfile,
  assertRequestedAgentMatchesExistingProfile,
  bootstrapProfileIntoExistingRoot,
  formatAmbiguousAgentSelectionError,
  resolveBootstrapAgent,
  resolveBootstrapAppConfig,
  selectDetectedAgent,
} from './bootstrap';
import {
  createBootstrapAcpConfig,
  createBootstrapCodexConfig,
  createBootstrapProfileConfig,
} from './factory';
import {
  ensureProfileDefaultWorkspace,
  hasLegacyConfig,
  migrateV1ToV2WithActiveBridgeHandling,
  resolveConvertedLegacyDefaultWorkspace,
  upgradeLegacyRuntimeDefaults,
} from './migration';
import {
  encryptedConfigForProfile,
  maybeMigratePlaintextSecret,
  maybeMigrateRootPlaintextSecret,
} from './secrets';
import type { ProfileRuntime, ResolveProfileRuntimeOptions } from './types';

export type { ResolveProfileRuntimeOptions, ProfileRuntime } from './types';

export { type MaterializeEnvSecretForServiceOptions, materializeEnvSecretForService } from './secrets';

export function createRuntimeProfileConfig(input: CreateDefaultProfileConfigInput): ProfileConfig {
  return createDefaultProfileConfig({
    ...input,
    ...(input.agentKind === 'codex'
      ? { codex: input.codex ?? { binaryPath: process.env.LARK_CHANNEL_CODEX_BIN ?? 'codex' } }
      : {}),
    ...(input.agentKind === 'trae'
      ? { trae: input.trae ?? { binaryPath: process.env.LARK_CHANNEL_TRAE_BIN ?? 'traecli' } }
      : {}),
  });
}

export async function resolveProfileRuntime(
  opts: ResolveProfileRuntimeOptions,
): Promise<ProfileRuntime> {
  const rootDir = opts.config ? dirname(opts.config) : undefined;
  const recoveryConfigFile = opts.config ?? resolveAppPaths({ rootDir }).configFile;
  if (await hasLegacyLarkCliSourceOverlay(recoveryConfigFile)) {
    await recoverLegacyLarkCliSourceOverlay(recoveryConfigFile);
  }
  const requestedAgent = agentKindFromString(opts.agent);
  const explicitProfile = opts.profile;
  const activeProfile = explicitProfile ?? (await readActiveProfile(rootDir));
  let profile = activeProfile ?? requestedAgent;
  if (!profile && opts.allowBootstrap) {
    const detected = await detectInstalledAgents();
    if (detected.length === 0) {
      throw new Error(
        'no supported local agent found; install claude, codex, traecli, doubao or agy first',
      );
    }
    if (detected.length > 1) {
      const selected = await selectDetectedAgent(detected, opts.selectAgent);
      if (!selected) {
        throw new Error(formatAmbiguousAgentSelectionError(detected));
      }
      profile = selected;
    } else {
      profile = detected[0]?.kind;
    }
  }
  if (!profile && !opts.allowBootstrap) {
    throw new Error('active profile is required');
  }
  profile ??= 'claude';
  let appPaths = resolveAppPaths({ rootDir, profile });
  const configPath = opts.config ?? appPaths.configFile;

  const migrationError =
    requestedAgent && !supportsLegacyMigration(requestedAgent)
      ? `migrate the legacy config before creating a new ${requestedAgent} profile`
      : undefined;
  const needsMigration = await hasLegacyConfig(configPath);
  if (needsMigration && migrationError) throw new Error(migrationError);
  const migrationAgent =
    requestedAgent && supportsLegacyMigration(requestedAgent)
      ? requestedAgent
      : profile === 'codex' || profile === 'trae'
        ? profile
        : undefined;
  await migrateV1ToV2WithActiveBridgeHandling(
    {
      rootDir: appPaths.rootDir,
      profile: appPaths.profile,
      configFile: configPath,
      workspace: opts.workspace,
      ...(migrationAgent ? { agentKind: migrationAgent } : {}),
      ...(needsMigration && migrationAgent === 'trae'
        ? { trae: await createBootstrapAcpConfig('trae') }
        : {}),
      ...(needsMigration && migrationAgent === 'codex'
        ? { codex: await createBootstrapCodexConfig(undefined) }
        : {}),
    },
    opts.handleActiveBridgeMigrationConflict,
  );

  let rootConfig = await loadRootConfig(configPath);
  if (rootConfig) {
    if (!explicitProfile && !activeProfile) {
      profile = rootConfig.activeProfile;
      appPaths = resolveAppPaths({ rootDir, profile });
    }
    let profileConfig = rootConfig.profiles[profile];
    if (!profileConfig) {
      if (opts.allowBootstrap && explicitProfile) {
        return bootstrapProfileIntoExistingRoot({
          rootConfig,
          profile,
          requestedAgent,
          opts,
          appPaths,
          configPath,
        });
      }
      throw new Error(`profile not found: ${profile}`);
    }
    assertRequestedAgentMatchesExistingProfile(profile, profileConfig, requestedAgent);
    const runtimeUpgrade = upgradeLegacyRuntimeDefaults(rootConfig, profile);
    if (runtimeUpgrade.changed) {
      rootConfig = runtimeUpgrade.rootConfig;
    }
    const defaultWorkspaceUpgrade = await ensureProfileDefaultWorkspace(rootConfig, profile, appPaths);
    if (defaultWorkspaceUpgrade.changed) {
      rootConfig = defaultWorkspaceUpgrade.rootConfig;
    }
    if (runtimeUpgrade.changed || defaultWorkspaceUpgrade.changed) {
      await saveRootConfig(rootConfig, configPath);
      profileConfig = rootConfig.profiles[profile]!;
      log.info('profile', 'legacy-runtime-defaults-upgraded', {
        profile,
        permissions: runtimeUpgrade.permissions,
        codex: runtimeUpgrade.codex,
        workspace: defaultWorkspaceUpgrade.changed,
      });
    }
    assertBootstrapAppMatchesExistingProfile(opts, profile, profileConfig);
    const cfg = await maybeMigrateRootPlaintextSecret(rootConfig, profile, appPaths, configPath);
    return { cfg, profileConfig, configPath, appPaths, profile };
  }

  const existing = await loadConfig(configPath);
  if (isComplete(existing)) {
    if (migrationError) throw new Error(migrationError);
    assertBootstrapAppMatchesExistingConfig(opts, profile, existing);
    const cfg = await maybeMigratePlaintextSecret(existing, configPath, appPaths);
    const profileConfig = createRuntimeProfileConfig({
      agentKind: requestedAgent ?? 'claude',
      accounts: cfg.accounts,
      preferences: cfg.preferences,
      secrets: cfg.secrets,
    });
    profileConfig.workspaces.default = await resolveConvertedLegacyDefaultWorkspace(opts, appPaths);
    const root = createRootConfig(profile, profileConfig, cfg.secrets);
    await saveRootConfig(root, configPath);
    await writeActiveProfile(appPaths.rootDir, profile);
    return { cfg: runtimeProfileConfig(root, profile), profileConfig, configPath, appPaths, profile };
  }

  if (!opts.allowBootstrap) {
    throw new Error('config not initialized');
  }
  const bootstrapAgent = resolveBootstrapAgent(requestedAgent, profile) ?? 'claude';
  const workspace = opts.workspace;
  const fresh = await resolveBootstrapAppConfig(opts);
  const encrypted = await encryptedConfigForProfile(fresh, appPaths);
  const profileConfig = await createBootstrapProfileConfig({
    agentKind: bootstrapAgent,
    accounts: encrypted.accounts,
    preferences: encrypted.preferences,
    secrets: encrypted.secrets,
    workspace,
    defaultWorkspace: appPaths.defaultWorkspaceDir,
    profileDir: appPaths.profileDir,
  });
  const root = createRootConfig(profile, profileConfig, encrypted.secrets);
  await saveRootConfig(root, configPath);
  await writeActiveProfile(appPaths.rootDir, profile);
  console.log(`配置已保存到 ${configPath}\n`);
  return { cfg: runtimeProfileConfig(root, profile), profileConfig, configPath, appPaths, profile };
}
