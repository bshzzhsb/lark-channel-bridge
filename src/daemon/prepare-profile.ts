import { preFlightChecks } from '@/cli/preflight';
import {
  materializeEnvSecretForService,
  type ProfileRuntime,
  resolveProfileRuntime,
} from '@/runtime/profile-runtime';

/** Prepare an already configured profile before its first service start. */
export async function prepareProfileService(runtime: ProfileRuntime, skipCheckLarkCli?: boolean): Promise<void> {
  const { appPaths, configPath, profileConfig, profile, cfg } = runtime;
  const materialized = await materializeEnvSecretForService({ profile, config: configPath });
  const bridgeConfig = materialized
    ? (await resolveProfileRuntime({ profile, config: configPath, allowBootstrap: false })).cfg
    : cfg;
  await preFlightChecks({
    skipCheckLarkCli,
    bridgeConfig,
    profileConfig,
    appPaths,
    larkChannel: {
      profile,
      rootDir: appPaths.rootDir,
      configPath,
      larkCliConfigDir: appPaths.larkCliConfigDir,
      larkCliSourceConfigFile: appPaths.larkCliSourceConfigFile,
    },
  });
}
