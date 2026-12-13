import { readFile } from 'node:fs/promises';

import { usesThreadSessions } from '@/agent/capability';
import { statusCard } from '@/card/templates';
import { requiresFullAccess } from '@/config/agent-kinds';
import { profileAppPaths } from '@/config/config-ops';
import { accessToClaudePermissionMode, nativePermissionMode } from '@/config/permissions';
import type { ProfileConfig } from '@/config/profile/schema';
import { hasStructuredLarkCliUserAuth } from '@/lark-cli/identity-policy';
import { canRunAdminCommand } from '@/policy/access';

import { commandReplyOptions } from './reply';
import type { CommandContext } from './types';
import { effectiveWorkspaceCwd } from './workspace';

export function runtimeAccessStatus(profileConfig: ProfileConfig): { label: string; value: string } {
  if (requiresFullAccess(profileConfig.agentKind)) {
    const access = profileConfig.permissions.defaultAccess;
    const mode = nativePermissionMode(profileConfig.permissions, profileConfig.agentKind);
    return {
      label: 'access',
      value: access === 'full' ? `full（审批 ${mode}）` : `${access}（需要 full）`,
    };
  }
  if (profileConfig.agentKind === 'claude') {
    return {
      label: 'permission',
      value: accessToClaudePermissionMode(
        profileConfig.permissions.defaultAccess,
        profileConfig.permissions,
      ),
    };
  }
  return {
    label: 'sandbox',
    value: `${profileConfig.sandbox.defaultMode}/${profileConfig.sandbox.maxMode}`,
  };
}

async function larkCliStatus(
  ctx: CommandContext,
): Promise<'app' | 'user-ready' | 'user-missing' | 'check-failed'> {
  const appPaths = profileAppPaths(ctx.controls);
  try {
    const raw = JSON.parse(await readFile(appPaths.larkCliTargetConfigFile, 'utf8')) as {
      apps?: Array<{
        appId?: string;
        brand?: string;
        defaultAs?: string;
        strictMode?: string;
        users?: unknown;
      }>;
    };
    const app = raw.apps?.find(
      (candidate) =>
        candidate.appId === ctx.controls.profileConfig.accounts.app.id &&
        candidate.brand === ctx.controls.profileConfig.accounts.app.tenant,
    );
    if (
      app?.defaultAs === 'auto' &&
      app.strictMode === 'off' &&
      hasStructuredLarkCliUserAuth(app.users)
    ) {
      return 'user-ready';
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 'check-failed';
  }
  if (
    ctx.controls.profileConfig.larkCli.identityPreset === 'user-default' &&
    canRunAdminCommand(ctx.controls.profileConfig, ctx.controls, ctx.msg.senderId).ok
  ) {
    return 'user-missing';
  }
  return 'app';
}

export async function handleStatus(_args: string, ctx: CommandContext): Promise<void> {
  const cwd = effectiveWorkspaceCwd(ctx);
  const sess = ctx.sessions.getRaw(ctx.scope);
  const isThreadAgent = usesThreadSessions(ctx.controls.profileConfig.agentKind);
  const catalogEntry =
    isThreadAgent && ctx.sessionCatalog && ctx.sessionCatalogIdentity
      ? ctx.sessionCatalog.activeFor(ctx.sessionCatalogIdentity)
      : undefined;
  const card = statusCard({
    profileName: ctx.controls.profile,
    cwd,
    sessionId: isThreadAgent ? catalogEntry?.threadId : sess?.sessionId,
    emptySessionText: isThreadAgent ? '(未建立)' : undefined,
    sessionStale: !isThreadAgent && Boolean(cwd && sess && sess.cwd !== cwd),
    agentName: ctx.agent.displayName,
    runtimeAccess: runtimeAccessStatus(ctx.controls.profileConfig),
    larkCliStatus: await larkCliStatus(ctx),
    activeRun: Boolean(ctx.activeRuns.get(ctx.scope)),
    activeScopes: ctx.activeRuns.scopes().filter((scope) => !scope.startsWith('comment:')),
    activeCommentScopes: ctx.activeRuns.scopes().filter((scope) => scope.startsWith('comment:')),
    queue: ctx.processPool?.snapshot(),
    ownerState: formatOwnerState(ctx),
    scope: ctx.scope,
    chatMode: ctx.chatMode,
  });
  await ctx.channel.send(ctx.msg.chatId, { card }, commandReplyOptions(ctx));
}

export function formatOwnerState(ctx: CommandContext): string {
  const state = ctx.controls.ownerRefreshState;
  const owner = ctx.controls.botOwnerId ? 'present' : 'missing';
  const refreshed = ctx.controls.ownerRefreshedAt
    ? ` refreshed=${new Date(ctx.controls.ownerRefreshedAt).toISOString()}`
    : '';
  return `${state} owner=${owner}${refreshed}`;
}
