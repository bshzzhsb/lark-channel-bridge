import { createHmac, randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { resolveExecutablePath } from '@/agent/detection';
import { localAgentCommand, requiresFullAccess } from '@/config/agent-kinds';
import { resolveAppPaths } from '@/config/app-paths';
import { getSecret, removeSecret, setSecret } from '@/config/keystore';
import type { ProfileConfig, RootConfig } from '@/config/profile/schema';
import { loadRootConfig, saveRootConfig, withConfigFileLock } from '@/config/profile/store';
import { isSecretRef, secretKeyForApp } from '@/config/schema';
import { buildEncryptedAccountConfig } from '@/config/store';

import { asRecord } from '../api/input';
import type { StartupView } from '../api/types';
import { HttpError } from '../http';
import { onboardValidate, requireProfileAgentKind } from '../onboard';
import { checkReference, parseProviders, parseReference, providerView } from './providers';

const revisionKey = randomBytes(32);

function view(root: RootConfig, name: string): StartupView {
  const profile = root.profiles[name];
  if (!profile) throw new HttpError(404, 'Profile 不存在');
  const { agentKind, accounts: { app }, codex, trae, doubao, agy, secrets } = profile;
  // 版本标识覆盖脱敏字段，避免多个窗口相互覆盖全局密钥配置。
  const revision = createHmac('sha256', revisionKey)
    .update(JSON.stringify([agentKind, app, codex, trae, doubao, agy, secrets, root.secrets])).digest('hex');
  return {
    revision, agentKind,
    binaries: { codex: codex?.binaryPath, trae: trae?.binaryPath, doubao: doubao?.binaryPath, agy: agy?.binaryPath },
    codexHome: codex?.codexHome ?? '',
    inheritCodexHome: codex?.inheritCodexHome ?? true,
    ignoreRules: codex?.ignoreRules ?? true,
    ignoreUserConfig: codex?.ignoreUserConfig ?? false,
    appId: app.id, tenant: app.tenant,
    reference: isSecretRef(app.secret) ? app.secret : null,
    secrets: providerView(secrets), globalSecrets: providerView(root.secrets),
  };
}

export async function startupView(profile: string, rootDir?: string) {
  const root = await loadRootConfig(resolveAppPaths({ rootDir }).configFile);
  if (!root) throw new HttpError(404, '配置不存在');
  return view(root, profile);
}

async function updateAgent(profile: ProfileConfig, input: Record<string, unknown>) {
  const kind = requireProfileAgentKind(input.agentKind);
  if (kind !== profile.agentKind) {
    if (requiresFullAccess(kind) && profile.permissions.defaultAccess !== 'full')
      throw new HttpError(400, '请先在常规设置中将执行权限调整为完全访问');
    profile.agentKind = kind;
    // 模型和档位由各 Agent 自行定义，切换时清除旧选择。
    delete profile.preferences.model;
    delete profile.preferences.reasoningEffort;
    delete profile.preferences.agentOptions;
  }
  if (kind === 'claude') return;
  const binary = asRecord(input.binaries)[kind];
  if (binary !== undefined && typeof binary !== 'string') throw new HttpError(400, '启动路径无效');
  let binaryPath = profile[kind]?.binaryPath;
  if (!binaryPath || binary !== binaryPath) {
    try {
      binaryPath = await resolveExecutablePath(binary?.trim() || localAgentCommand(kind));
      if (!(await stat(binaryPath)).isFile()) throw Error();
    } catch {
      throw new HttpError(400, '找不到可执行文件，请检查路径和执行权限');
    }
  }
  if (kind !== 'codex') {
    profile[kind] = { binaryPath };
    return;
  }
  const { codexHome, inheritCodexHome, ignoreRules, ignoreUserConfig } = input;
  if (typeof codexHome !== 'string' || (codexHome.trim() && !isAbsolute(codexHome.trim())) ||
    typeof inheritCodexHome !== 'boolean' || typeof ignoreRules !== 'boolean' || typeof ignoreUserConfig !== 'boolean')
    throw new HttpError(400, '请检查 Codex 配置，CODEX_HOME 需为绝对路径或留空');
  profile.codex = {
    ...(profile.codex?.binaryPath === binaryPath ? profile.codex : {}),
    binaryPath, codexHome: codexHome.trim() || undefined, inheritCodexHome, ignoreRules, ignoreUserConfig,
  };
}

export async function saveStartup(profile: string, body: unknown, rootDir?: string) {
  const paths = resolveAppPaths({ rootDir, profile });
  const input = asRecord(body);
  const { tenant, appId, appSecret } = input;
  if ((tenant !== 'feishu' && tenant !== 'lark') || typeof appId !== 'string' || !appId.trim() ||
      appId.trim() !== appId || typeof appSecret !== 'string')
    throw new HttpError(400, '请检查应用凭据');
  if (appSecret.trim()) await onboardValidate(input);

  return withConfigFileLock(paths.configFile, async () => {
    const root = await loadRootConfig(paths.configFile);
    const target = root?.profiles[profile];
    if (!root || !target) throw new HttpError(404, 'Profile 不存在');
    const before = view(root, profile);
    if (before.revision !== input.revision) throw new HttpError(409, '配置已变化，请重新打开设置');
    await updateAgent(target, input);

    const changed = (key: 'secrets' | 'globalSecrets' | 'reference') =>
      JSON.stringify(input[key]) !== JSON.stringify(before[key]);
    if (appSecret.trim() && changed('reference'))
      throw new HttpError(400, '不能同时更新密钥和密钥引用');
    if (changed('globalSecrets')) root.secrets = parseProviders(input.globalSecrets, root.secrets);
    if (changed('secrets')) target.secrets = parseProviders(input.secrets, target.secrets);
    const key = secretKeyForApp(appId);
    if (appSecret.trim()) {
      const encrypted = await buildEncryptedAccountConfig(appId, tenant, undefined, paths);
      target.accounts = encrypted.accounts;
      // 轮换密钥时避免覆盖其他 Profile 的同名自定义提供方。
      const bridge = root.secrets?.providers?.bridge;
      if (!target.secrets && bridge && bridge.command !== paths.secretsGetterScript)
        target.secrets = { ...root.secrets };
      const scope = target.secrets ? target : root;
      scope.secrets = { ...scope.secrets, providers: { ...scope.secrets?.providers, ...encrypted.secrets?.providers } };
    } else if (changed('reference')) {
      target.accounts.app = { id: appId, tenant, secret: parseReference(input.reference) };
    } else if (appId !== before.appId || tenant !== before.tenant) {
      throw new HttpError(400, '更换应用时需填写新密钥或更新密钥引用');
    }

    // 全局修改也要检查继承该提供方的其他 Profile，避免下次启动时找不到密钥。
    for (const item of Object.values(root.profiles)) {
      if (item !== target && (!changed('globalSecrets') || item.secrets)) continue;
      const ref = item.accounts.app.secret;
      if (isSecretRef(ref)) checkReference(ref, item.secrets ?? root.secrets);
    }
    const old = appSecret.trim() ? await getSecret(key, paths) : undefined;
    if (appSecret.trim()) await setSecret(key, appSecret.trim(), paths);
    try {
      await saveRootConfig(root, paths.configFile);
    } catch (err) {
      if (appSecret.trim()) {
        if (old === undefined) await removeSecret(key, paths);
        else await setSecret(key, old, paths);
      }
      throw err;
    }
    return { ok: true };
  });
}
