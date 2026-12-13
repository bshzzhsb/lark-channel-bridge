import { isAbsolute } from 'node:path';

import { requiresFullAccess } from '@/config/agent-kinds';
import type { ExecutionPatch } from '@/config/config-ops';
import { normalizePermissions, permissionsToLegacySandbox } from '@/config/permissions';
import type { AttachmentConfig, ProfileConfig } from '@/config/profile/schema';
import type { AppPreferences } from '@/config/schema';
import { resolveWorkingDirectory } from '@/policy/workspace';

import { HttpError } from '../http';
import { asRecord } from './input';

function integer(value: unknown, name: string, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new HttpError(400, max === Number.MAX_SAFE_INTEGER
      ? `附件设置 ${name} 必须为正整数（数量、字节或毫秒）`
      : `${name} 必须是 ${min} 到 ${max} 之间的整数`);
  return value;
}

export async function parseExecution(
  input: Record<string, unknown>,
  profile: ProfileConfig,
  preferences: AppPreferences,
): Promise<ExecutionPatch> {
  const patch: ExecutionPatch = {};
  if (input.workspace !== undefined) {
    if (typeof input.workspace !== 'string' || !isAbsolute(input.workspace.trim()))
      throw new HttpError(400, '请填写工作目录的绝对路径');
    const result = await resolveWorkingDirectory(input.workspace);
    if (!result.ok) throw new HttpError(400, result.userVisible);
    patch.workspaces = { default: result.cwdRealpath };
  }

  if (input.permissions !== undefined) {
    const raw = asRecord(input.permissions);
    if (!raw.defaultAccess || !raw.maxAccess) throw new HttpError(400, '请选择默认权限和权限上限');
    try {
      const { permissions } = normalizePermissions({ permissions: raw });
      if (requiresFullAccess(profile.agentKind) && permissions.defaultAccess !== 'full')
        throw Error('该 Agent 仅支持完全访问');
      // 权限与旧版沙箱来自同一份配置，在线进程也需要同步。
      patch.permissions = permissions;
      patch.permissionSource = 'permissions';
      patch.sandbox = permissionsToLegacySandbox(permissions);
    } catch (error) {
      throw new HttpError(400, '执行权限无效，请检查权限上限。' + String(error));
    }
  }

  if (input.agentStopGraceMs !== undefined)
    preferences.agentStopGraceMs = integer(input.agentStopGraceMs, '停止等待时间', 100, 30000);

  if (input.attachments !== undefined) {
    const raw = asRecord(input.attachments);
    const attachments = { ...profile.attachments };
    for (const key of Object.keys(attachments) as (keyof AttachmentConfig)[]) {
      if (raw[key] !== undefined) attachments[key] = integer(raw[key], key);
    }
    patch.attachments = attachments;
  }
  return patch;
}
