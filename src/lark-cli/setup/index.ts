import * as p from '@clack/prompts';

import { buildLarkChannelEnv } from '@/agent/lark-channel-env';
import type { AppPaths } from '@/config/app-paths';
import { type ProfileConfig } from '@/config/profile/schema';
import type { AppConfig } from '@/config/schema';
import { writeLarkCliSourceProjection } from '@/lark-cli/profile-projection';

import {
  copyLocalUsersToPrivateTarget,
  detectLocalSameAppUser,
  persistLarkCliConfig,
  privateSameAppUserReady,
  readPrivateTarget,
  shouldAttemptLocalUserImport,
  shouldSkipLocalUserImport,
  switchLarkCliIdentityPolicy,
} from './account';
import { bindLarkCliWithCompatibility, printBindFailedWarning } from './binding';
import { runLarkConfig } from './config';
import { ensureLarkCliInstalled } from './install';
import type { LarkCliSetupOptions } from './types';

export type { LarkCliSetupOptions } from './types';

export async function setupLarkCli(opts: LarkCliSetupOptions): Promise<void> {
  if (opts.skipCheckLarkCli) return;
  const bridgeConfig = opts.bridgeConfig;
  const appPaths = opts.appPaths;
  const privateBinding =
    bridgeConfig !== undefined && appPaths !== undefined && opts.larkChannel !== undefined;
  if (privateBinding) {
    await writeLarkCliSourceProjection(bridgeConfig, appPaths);
  }
  const larkChannelEnv = opts.larkChannel ? buildLarkChannelEnv(opts.larkChannel) : undefined;
  const legacyLarkChannelEnv = opts.larkChannel
    ? buildLarkChannelEnv({ ...opts.larkChannel, larkCliConfigDir: undefined })
    : undefined;
  const profileArgs =
    privateBinding || !opts.larkChannel?.profile ? [] : ['--profile', opts.larkChannel.profile];

  if (!(await ensureLarkCliInstalled())) return;

  if (privateBinding) {
    const target = await readPrivateTarget(appPaths, bridgeConfig);

    // 团队模式强制使用机器人身份，保留个人模式下的身份偏好。
    if (opts.profileConfig?.mode === 'team') {
      if (!target.sameApp) {
        await bindLarkCliWithCompatibility(
          profileArgs,
          larkChannelEnv,
          appPaths,
          privateBinding,
          'bot-only',
        );
      } else if (target.identityPreset !== 'bot-only') {
        await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'bot-only');
      }
      return;
    }

    if (target.sameApp) {
      if (shouldSkipLocalUserImport(opts.profileConfig?.larkCli)) {
        if (target.identityPreset !== 'bot-only') {
          await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'bot-only');
        }
        await persistLarkCliConfig(opts, {
          identityPreset: 'bot-only',
          importStatus: 'not-needed',
          reason: 'manual-bot-only',
        });
      } else if (target.hasUserAuth) {
        const ready =
          target.identityPreset === 'user-default' ||
          (await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'user-default')).success;
        if (ready) {
          await persistLarkCliConfig(opts, {
            identityPreset: 'user-default',
            importStatus: 'skipped-existing-private-user',
            reason: 'existing-private-user',
          });
        } else {
          await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'bot-only');
          await persistLarkCliConfig(opts, {
            identityPreset: 'bot-only',
            importStatus: 'failed',
            reason: 'private-user-policy-switch-failed',
          });
        }
      } else if (shouldAttemptLocalUserImport(opts)) {
        const localUser = await detectLocalSameAppUser(bridgeConfig, legacyLarkChannelEnv);
        if (localUser.status === 'imported') {
          await importLocalUser(appPaths, bridgeConfig, localUser.users, {
            identity: target.identityPreset,
          });
          return;
        } else {
          await persistLarkCliConfig(opts, {
            identityPreset: target.identityPreset ?? 'bot-only',
            importStatus: localUser.status,
            reason: localUser.reason,
          });
        }
      }

      const showResult = await runLarkConfig(profileArgs, ['show'], larkChannelEnv);
      if (showResult.success) return;
    }
  }

  if (!privateBinding) {
    const showResult = await runLarkConfig(profileArgs, ['show'], larkChannelEnv);
    if (showResult.success) return;
  }

  const localUser =
    privateBinding && shouldSkipLocalUserImport(opts.profileConfig?.larkCli)
      ? { status: 'not-needed' as const, reason: 'manual-bot-only' }
      : privateBinding && shouldAttemptLocalUserImport(opts)
        ? await detectLocalSameAppUser(bridgeConfig, legacyLarkChannelEnv)
        : { status: 'not-needed' as const, reason: 'not-private-binding' };
  const sBind = p.spinner();
  sBind.start('Initializing lark-cli configuration');
  const bindResult = await bindLarkCliWithCompatibility(
    profileArgs,
    larkChannelEnv,
    appPaths,
    privateBinding,
    'bot-only',
  );
  if (!bindResult.success) {
    sBind.error('lark-cli configuration failed');
    if (privateBinding) {
      await persistLarkCliConfig(opts, {
        identityPreset: 'bot-only',
        importStatus: localUser.status === 'imported' ? 'failed' : localUser.status,
        reason: 'bind-failed',
      });
    }
    printBindFailedWarning(bindResult, appPaths);
    return;
  }
  if (privateBinding) {
    if (localUser.status === 'imported') {
      await importLocalUser(appPaths, bridgeConfig, localUser.users);
    } else {
      await persistLarkCliConfig(opts, {
        identityPreset: 'bot-only',
        importStatus: localUser.status,
        reason: localUser.reason,
      });
    }
  }
  sBind.stop('lark-cli configuration ready');
  p.outro('Done');

  // 首次绑定和修复已有绑定共用导入、校验和回退步骤。
  async function importLocalUser(
    paths: AppPaths,
    config: AppConfig,
    users: unknown,
    existing?: { identity?: ProfileConfig['larkCli']['identityPreset'] },
  ) {
    await copyLocalUsersToPrivateTarget(paths, config, users);
    const switched = await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'user-default');
    if (switched.success && (await privateSameAppUserReady(profileArgs, larkChannelEnv, config))) {
      await persistLarkCliConfig(opts, {
        identityPreset: 'user-default',
        importStatus: 'imported',
        reason: 'same-app-local-user',
      });
      return;
    }

    await switchLarkCliIdentityPolicy(profileArgs, larkChannelEnv, 'bot-only');
    await persistLarkCliConfig(opts, {
      identityPreset: existing?.identity ?? 'bot-only',
      importStatus: 'failed',
      reason: switched.success
        ? 'private-user-missing-after-switch'
        : existing
          ? 'local-user-policy-switch-failed'
          : 'user-policy-switch-failed',
    });
  }
}
