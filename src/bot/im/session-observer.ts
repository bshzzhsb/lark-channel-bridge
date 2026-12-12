import type { AgentEvent } from '@/agent/types';
import type { StartRunFlowResult } from '@/bot/run-flow';
import { recordRunSessionEvent } from '@/bot/run-flow';
import { getRunIdleTimeoutMs } from '@/config/schema';
import { log } from '@/core/logger';

import type { ImRunnerDeps, PreparedImRun } from './runner';
import type { ImRunRequest } from './types';

export function createSessionObserver(
  deps: ImRunnerDeps,
  request: ImRunRequest,
  prepared: PreparedImRun,
  flow: Extract<StartRunFlowResult, { ok: true }>,
) {
  const { sessions, sessionCatalog } = deps;
  const { scope, runOptions } = request;
  const { capability, requestedModel } = prepared;
  const cwd = flow.cwdRealpath;

  if (flow.resumeFrom) {
    log.info('session', 'resume', { sessionId: flow.resumeFrom, cwd });
  } else {
    log.info('session', 'fresh', { cwd });
  }

  let observedSessionId: string | undefined;
  let observedThreadId: string | undefined;
  const recordSession = (evt: AgentEvent): void => {
    if (evt.type === 'system' || evt.type === 'done') {
      observedSessionId = evt.sessionId ?? observedSessionId;
      observedThreadId = evt.threadId ?? observedThreadId;
    }

    if (runOptions?.persistSession === false) return;

    recordRunSessionEvent({
      scopeId: scope,
      sessions,
      sessionCatalog,
      capability,
      policy: flow.policy,
      event: evt,
    });

    if (evt.type === 'system' && evt.sessionId) {
      log.info('session', 'set', { sessionId: evt.sessionId });
    }

    // 同时记录请求值和协议返回的实际模型，便于排查模型选择差异。
    if (evt.type === 'system' && evt.model) {
      log.info('session', 'model', {
        requested: requestedModel ?? 'default',
        actual: evt.model,
      });
    }

    if (evt.type === 'system' && evt.threadId) {
      log.info('session', 'set-thread', { threadId: evt.threadId });
    }
  };

  return {
    record: recordSession,
    result: () => ({ sessionId: observedSessionId, threadId: observedThreadId }),
  };
}

export function resolveIdleTimeout(deps: ImRunnerDeps, scope: string) {
  const { sessions, controls } = deps;

  const scopeOverride = sessions.getIdleTimeoutMinutes(scope);
  const idleTimeoutMs =
    scopeOverride !== undefined
      ? scopeOverride > 0
        ? scopeOverride * 60_000
        : undefined
      : getRunIdleTimeoutMs(controls.cfg);

  if (idleTimeoutMs) {
    log.info('flush', 'idle-watchdog', { idleTimeoutMs });
  }

  return idleTimeoutMs;
}

export function createCardRenderOptions(
  deps: ImRunnerDeps,
  request: ImRunRequest,
  prepared: PreparedImRun,
  flow: Extract<StartRunFlowResult, { ok: true }>,
) {
  const { callbackAuth } = deps;
  const { scope } = request;
  const { chatId, firstMsg } = prepared;
  const { execution } = flow;
  const cardRenderOptions = callbackAuth
    ? {
        signCallback: (action: string) =>
          callbackAuth.sign({
            runId: execution.runId,
            scope,
            chatId,
            operatorOpenId: firstMsg.senderId,
            action,
            policyFingerprint: flow.policy.policyFingerprint,
            ttlMs: 24 * 60 * 60 * 1000,
          }),
      }
    : {};

  return cardRenderOptions;
}
