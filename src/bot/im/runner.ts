import type { LarkChannel } from '@larksuite/channel';

import { capabilityForProfile } from '@/agent/capability';
import { replyOptions } from '@/bot/reply-placement';
import { deliverRunReply } from '@/bot/run/reply';
import type { StartRunFlowResult } from '@/bot/run-flow';
import { startRunFlow } from '@/bot/run-flow';
import { policyThreadId } from '@/bot/topic-scope';
import { approvalCard } from '@/card/approval';
import type { CallbackAuth } from '@/card/callback-auth';
import type { Controls } from '@/commands';
import { getAgentStopGraceMs } from '@/config/schema';
import { log } from '@/core/logger';
import { toPolicyAttachment } from '@/media/attachment';
import type { MediaCache } from '@/media/cache';
import { canUseDm, canUseGroup } from '@/policy/access';
import type { ScopeContext } from '@/policy/run-policy';
import type { RunExecutor } from '@/runtime/run-executor';
import type { SessionCatalog } from '@/session/catalog';
import type { SessionStore } from '@/session/store';
import type { WorkspaceStore } from '@/workspace/store';

import { createImPromptPreparer } from './prompt';
import { createCardRenderOptions, createSessionObserver, resolveIdleTimeout } from './session-observer';
import type { ImRunner, ImRunRequest, ImRunResult } from './types';

export interface ImRunnerDeps {
  onProgress?: (messageId: string) => Promise<void>;
  channel: LarkChannel;
  executor: RunExecutor;
  sessions: SessionStore;
  sessionCatalog?: SessionCatalog;
  workspaces: WorkspaceStore;
  media: MediaCache;
  controls: Controls;
  callbackAuth?: CallbackAuth;
}

export function createImRunner(deps: ImRunnerDeps) {
  const preparePrompt = createImPromptPreparer(deps);
  const activePolicyFingerprints = new Map<string, string>();
  const execute: ImRunner = async (request) => {
    try {
      if (request.runOptions?.beforeRun && !(await request.runOptions.beforeRun())) return;
      return await executeImRun(deps, request, preparePrompt, activePolicyFingerprints);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);

      await request.cotRun.fail(reason, 'agent-run-failed', { scope: request.scope });
      throw err;
    } finally {
      activePolicyFingerprints.delete(request.scope);
      await request.cotRun.finish('done');
    }
  };

  const chains = new Map<string, Promise<unknown>>();
  const run: ImRunner = (request) => {
    const previous = chains.get(request.scope) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(() => execute(request));
    chains.set(request.scope, result);
    void result
      .finally(() => {
        if (chains.get(request.scope) === result) chains.delete(request.scope);
      })
      .catch(() => {});
    return result;
  };

  return { run, policyFingerprintForScope: (scope: string) => activePolicyFingerprints.get(scope) };
}

async function prepareImRun(
  deps: ImRunnerDeps,
  request: ImRunRequest,
  preparePrompt: ReturnType<typeof createImPromptPreparer>,
) {
  const { controls, workspaces } = deps;
  const { batch, scope, mode, runOptions } = request;
  const firstMsg = batch[0];
  const lastMsg = batch[batch.length - 1];

  if (!firstMsg || !lastMsg) return;

  const chatId = firstMsg.chatId;
  const threadId = firstMsg.threadId;

  if (scope.startsWith(`${chatId}:root:`) && !workspaces.cwdFor(scope)) {
    const inheritedCwd = workspaces.cwdFor(chatId);

    if (inheritedCwd) workspaces.setCwd(scope, inheritedCwd);
  }

  const prompt = await preparePrompt(request);
  // Existing topics always stay threaded; ordinary group and DM messages
  // follow their independent profile preferences.
  const sendOpts = runOptions?.sendOpts ?? replyOptions(controls.cfg, lastMsg, mode === 'topic');

  log.info('flush', 'reply-target', {
    scope,
    mode,
    chatId,
    threadId,
    replyTo: sendOpts.replyTo,
    replyInThread: sendOpts.replyInThread === true,
  });

  const accessDecision =
    firstMsg.chatType === 'p2p'
      ? canUseDm(controls.profileConfig, controls, firstMsg.senderId)
      : canUseGroup(controls.profileConfig, controls, firstMsg.chatId, firstMsg.senderId);
  const scopeContext: ScopeContext = {
    source: 'im',
    chatId,
    actorId: firstMsg.senderId,
    ...(policyThreadId(scope, chatId, threadId)
      ? { threadId: policyThreadId(scope, chatId, threadId) }
      : {}),
  };
  const profileCapability = capabilityForProfile(controls.profileConfig);
  const capability =
    runOptions?.access === 'read-only'
      ? {
          ...profileCapability,
          permissions: { ...profileCapability.permissions, maxAccess: 'read-only' as const },
        }
      : profileCapability;

  return { ...prompt, firstMsg, lastMsg, chatId, sendOpts, accessDecision, scopeContext, capability };
}

export type PreparedImRun = NonNullable<Awaited<ReturnType<typeof prepareImRun>>>;

function submitImRun(deps: ImRunnerDeps, request: ImRunRequest, prepared: PreparedImRun) {
  const { controls, sessions, sessionCatalog, workspaces, executor } = deps;
  const { scope, runOptions } = request;
  const { scopeContext, prompt, attachments, accessDecision, capability } = prepared;

  return startRunFlow({
    approve: approvalCard(
      deps.channel,
      controls.profile,
      prepared.chatId,
      prepared.firstMsg.senderId,
      prepared.sendOpts,
    ),
    scopeId: scope,
    scope: scopeContext,
    prompt,
    attachments: attachments.map(toPolicyAttachment),
    access: accessDecision,
    capability,
    profileConfig: controls.profileConfig,
    sessions,
    sessionCatalog,
    workspaces,
    executor,
    now: Date.now(),
    stopGraceMs: getAgentStopGraceMs(controls.cfg),
    observability: {
      profile: controls.profile,
      agent: capability.agentId,
      source: 'im',
      stage: runOptions?.stage ?? 'submit',
    },
  });
}

async function reportRejection(
  deps: ImRunnerDeps,
  request: ImRunRequest,
  prepared: PreparedImRun,
  flow: Extract<StartRunFlowResult, { ok: false }>,
) {
  const { channel } = deps;
  const { scope, cotRun, runOptions } = request;
  const { chatId, sendOpts } = prepared;

  log.info('run-flow', 'rejected', { scope, code: flow.rejectReason.code });
  log.warn('policy', 'denied', {
    scope,
    source: 'im',
    code: flow.rejectReason.code,
  });
  await cotRun.fail(flow.rejectReason.userVisible, flow.rejectReason.code, { scope });

  const errorReported = runOptions?.reply !== 'silent';

  if (errorReported) {
    await channel.send(chatId, { markdown: flow.rejectReason.userVisible }, sendOpts);
  }

  return { error: flow.rejectReason.userVisible, errorReported };
}

async function executeImRun(
  deps: ImRunnerDeps,
  request: ImRunRequest,
  preparePrompt: ReturnType<typeof createImPromptPreparer>,
  activePolicyFingerprints: Map<string, string>,
): Promise<ImRunResult | undefined> {
  const prepared = await prepareImRun(deps, request, preparePrompt);

  if (!prepared) return;

  const flow = await submitImRun(deps, request, prepared);

  if (!flow.ok) return reportRejection(deps, request, prepared, flow);

  activePolicyFingerprints.set(request.scope, flow.policy.policyFingerprint);

  const observer = createSessionObserver(deps, request, prepared, flow);

  const idleTimeoutMs = resolveIdleTimeout(deps, request.scope);

  const cardRenderOptions = createCardRenderOptions(deps, request, prepared, flow);

  return deliverRunReply({
    channel: deps.channel,
    controls: deps.controls,
    request,
    prepared,
    flow,
    onProgress: deps.onProgress,
    recordSession: observer.record,
    observedSession: observer.result,
    idleTimeoutMs,
    cardRenderOptions,
  });
}
