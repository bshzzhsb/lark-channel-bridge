import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Controls } from '@/commands';
import { resolveAppPaths } from '@/config/app-paths';
import { resolveWorkingDirectory } from '@/policy/workspace';

export async function resolveCommentWorkingDirectory(
  configuredCwd: string | undefined,
  defaultCwd: string | undefined,
  managedFallbackCwd: string,
): Promise<
  | {
      ok: true;
      requestedCwd: string;
      cwdRealpath: string;
      fallback?: { from: string; to: 'profile-default' | 'managed-default'; reason: string };
    }
  | {
      ok: false;
      requestedCwd: string;
      cwdRealpath: string;
      reason: string;
      userVisible: string;
    }
> {
  const failures: string[] = [];
  if (configuredCwd) {
    const configured = await resolveWorkingDirectory(configuredCwd);
    if (configured.ok) return configured;
    failures.push(configured.userVisible);
    if (defaultCwd) {
      const fallback = await resolveWorkingDirectory(defaultCwd);
      if (fallback.ok) {
        return {
          ...fallback,
          fallback: {
            from: 'document',
            to: 'profile-default',
            reason: configured.reason,
          },
        };
      }
      failures.push(fallback.userVisible);
      return resolveManagedCommentWorkingDirectory(
        managedFallbackCwd,
        'document/profile-default',
        fallback.reason,
        failures,
      );
    }
    return resolveManagedCommentWorkingDirectory(
      managedFallbackCwd,
      'document',
      configured.reason,
      failures,
    );
  }

  if (!defaultCwd) {
    return resolveManagedCommentWorkingDirectory(
      managedFallbackCwd,
      'missing-default',
      'missing-default-cwd',
      failures,
    );
  }
  const workspace = await resolveWorkingDirectory(defaultCwd);
  if (workspace.ok) return workspace;
  failures.push(workspace.userVisible);
  return resolveManagedCommentWorkingDirectory(
    managedFallbackCwd,
    'profile-default',
    workspace.reason,
    failures,
  );
}

async function resolveManagedCommentWorkingDirectory(
  managedFallbackCwd: string,
  fallbackFrom: string,
  fallbackReason: string,
  failures: string[],
): Promise<
  | {
      ok: true;
      requestedCwd: string;
      cwdRealpath: string;
      fallback: { from: string; to: 'managed-default'; reason: string };
    }
  | {
      ok: false;
      requestedCwd: string;
      cwdRealpath: string;
      reason: string;
      userVisible: string;
    }
> {
  try {
    await mkdir(managedFallbackCwd, { recursive: true, mode: 0o700 });
  } catch (err) {
    return {
      ok: false,
      requestedCwd: managedFallbackCwd,
      cwdRealpath: managedFallbackCwd,
      reason: 'managed-fallback-unavailable',
      userVisible: [
        ...failures,
        `托管工作目录不可用：${err instanceof Error ? err.message : String(err)}`,
      ].join('；'),
    };
  }
  const workspace = await resolveWorkingDirectory(managedFallbackCwd);
  if (workspace.ok) {
    return {
      ...workspace,
      fallback: {
        from: fallbackFrom,
        to: 'managed-default',
        reason: fallbackReason,
      },
    };
  }
  return {
    ok: false,
    requestedCwd: managedFallbackCwd,
    cwdRealpath: managedFallbackCwd,
    reason: workspace.reason,
    userVisible: [...failures, workspace.userVisible].join('；'),
  };
}

export function managedDefaultWorkspaceForComments(controls: Controls): string {
  return resolveAppPaths({
    rootDir: dirname(controls.configPath),
    profile: controls.profile,
  }).defaultWorkspaceDir;
}
