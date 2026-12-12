import { expect, it, vi } from 'vitest';

import { handleServerRequest, translateCodexNotification } from '@/agent/codex/events';

it('translates streaming text, thinking and only the latest token usage', () => {
  expect(translateCodexNotification('item/agentMessage/delta', { delta: 'hello' })).toEqual({
    type: 'text',
    delta: 'hello',
  });
  expect(translateCodexNotification('item/reasoning/summaryTextDelta', { delta: 'plan' })).toEqual({
    type: 'thinking',
    delta: 'plan',
  });

  const last = { inputTokens: 8, outputTokens: 5, cachedInputTokens: 2, reasoningOutputTokens: 3 };
  expect(
    translateCodexNotification('thread/tokenUsage/updated', {
      tokenUsage: { total: { inputTokens: 123 }, last },
    }),
  ).toEqual({ type: 'usage', ...last });
  expect(translateCodexNotification('thread/tokenUsage/updated', {})).toBeUndefined();
});

it('pairs tool calls with results and ignores unrelated items and notifications', () => {
  const item = { id: 'tool1', type: 'mcpToolCall', tool: 'read', arguments: { path: 'README' } };
  expect(translateCodexNotification('item/started', { item })).toEqual({
    type: 'tool_use',
    id: 'tool1',
    name: 'read',
    input: item.arguments,
  });
  const failed = { ...item, status: 'failed', error: { message: 'missing' } };
  expect(translateCodexNotification('item/completed', { item: failed })).toEqual({
    type: 'tool_result',
    id: 'tool1',
    output: JSON.stringify(failed.error),
    isError: true,
  });

  expect(translateCodexNotification('item/started', { item: { type: 'agentMessage' } })).toBeUndefined();
  expect(translateCodexNotification('unknown', { item })).toBeUndefined();
});

it.each(['item/fileChange/requestApproval', 'item/commandExecution/requestApproval'])(
  'requires full access and explicit approval for %s',
  async (method) => {
    const approve = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const request = (sandbox: 'read-only' | 'danger-full-access') =>
      handleServerRequest({ approve }, method, { cwd: '/work' }, sandbox);

    expect(await request('read-only')).toEqual({ decision: 'decline' });
    expect(approve).not.toHaveBeenCalled();
    expect(await request('danger-full-access')).toEqual({ decision: 'decline' });
    expect(await request('danger-full-access')).toEqual({ decision: 'accept' });
    expect(approve).toHaveBeenCalledWith(JSON.stringify({ method, cwd: '/work' }));
  },
);

it('never grants extra permissions and leaves unknown requests unsupported', async () => {
  const approve = vi.fn();
  const request = (method: string) => handleServerRequest({ approve }, method, {}, 'danger-full-access');
  expect(await request('item/permissions/requestApproval')).toEqual({ permissions: {}, scope: 'turn' });
  expect(await request('unknown')).toBeUndefined();
  expect(approve).not.toHaveBeenCalled();
});
