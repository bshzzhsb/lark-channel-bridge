import type { LarkChannel } from '@larksuite/channel';
import { afterEach, expect, it, vi } from 'vitest';

import { approvalCard, decideApproval } from '@/card/approval';
import { sendManagedCard } from '@/card/managed';
import type { Controls } from '@/commands';

vi.mock('@/card/managed', () => ({
  sendManagedCard: vi.fn(async () => ({ messageId: 'om_one', cardId: 'card' })),
  updateManagedCard: vi.fn(async () => {}),
  forgetManagedCard: vi.fn(),
}));
const controls = { profile: 'work', profileConfig: { access: { admins: ['admin'] } } } as Controls;
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
async function ask() {
  const controller = new AbortController();
  const result = approvalCard(
    {} as LarkChannel,
    'work',
    'chat',
    'requester',
    {},
  )('test', controller.signal);
  await Promise.resolve();
  const card = vi.mocked(sendManagedCard).mock.calls[0]![2] as {
    body: { elements: { behaviors: { value: { id: string } }[] }[] };
  };
  const id = card.body.elements[2]!.behaviors[0]!.value.id;
  return { id, result, controller };
}
it.each(['admin', 'requester'])('only accepts the first authorized click by %s', async (actor) => {
  const { result, id } = await ask();
  expect(decideApproval(id, controls, 'chat', 'om_one', 'stranger', true)).toBe(false);
  expect(decideApproval(id, controls, 'chat', 'om_two', actor, true)).toBe(false);
  expect(decideApproval(id, controls, 'other', 'om_one', actor, true)).toBe(false);
  expect(decideApproval(id, controls, 'chat', 'om_one', actor, true)).toBe(true);
  expect(decideApproval(id, controls, 'chat', 'om_one', actor, false)).toBe(false);
  expect(await result).toBe(true);
});
it.each(['cancel', 'timeout'])('rejects on %s', async (mode) => {
  vi.useFakeTimers();
  const { result, controller, id } = await ask();
  if (mode === 'cancel') controller.abort();
  else vi.advanceTimersByTime(120000);
  expect(await result).toBe(false);
  expect(decideApproval(id, controls, 'chat', 'om_one', 'admin', true)).toBe(false);
});
