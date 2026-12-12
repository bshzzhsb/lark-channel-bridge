import { expect, it, vi } from 'vitest';

import { createSessionHandler, translateSessionUpdate } from '@/agent/acp/events';
import type { AcpSession } from '@/agent/acp/types';

it('updates idle configuration and emits messages only to the current turn', async () => {
  const session: Pick<AcpSession, 'id' | 'state' | 'turn'> = { id: 'one', state: {} };
  const handle = createSessionHandler(session, 'danger-full-access');
  const configOptions = [{ id: 'model', currentValue: 'beta' }];
  await handle('session/update', {
    sessionId: 'one',
    update: { sessionUpdate: 'config_option_update', configOptions },
  });
  expect(session.state.configOptions).toEqual(configOptions);

  const emit = vi.fn();
  session.turn = { emit, signal: new AbortController().signal, approve: vi.fn() };
  const update = { sessionUpdate: 'agent_message_chunk', content: { text: 'hi' } };
  await handle('session/update', { sessionId: 'other', update });
  await handle('session/update', { sessionId: 'one', update });
  expect(emit).toHaveBeenCalledOnce();
  expect(emit).toHaveBeenCalledWith({ type: 'text', delta: 'hi' });
});

it.each([
  ['other', 'danger-full-access', 'allow_once'],
  ['one', 'read-only', 'allow_once'],
  ['one', 'danger-full-access', 'allow_always'],
] as const)('rejects unsafe permission selection %s %s %s', async (sessionId, sandbox, kind) => {
  const approve = vi.fn(async () => true);
  const turn = { approve, signal: new AbortController().signal, emit: vi.fn() };
  const handle = createSessionHandler({ id: 'one', state: {}, turn }, sandbox);

  const result = await handle('session/request_permission', {
    sessionId,
    options: [{ kind, optionId: 'a' }],
  });
  expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
  expect(approve).not.toHaveBeenCalled();
});

it('waits for terminal tool updates before reporting the result', () => {
  const update = { sessionUpdate: 'tool_call_update', toolCallId: 'tool' };
  expect(translateSessionUpdate({ ...update, status: 'in_progress' })).toBeUndefined();
  expect(translateSessionUpdate({ ...update, status: 'failed' })).toMatchObject({
    type: 'tool_result',
    id: 'tool',
    isError: true,
  });
});
