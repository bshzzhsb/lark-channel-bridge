import type { NormalizedMessage } from '@larksuite/channel';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PendingQueue } from '@/bot/pending-queue';
import { withTrace } from '@/core/logger';

afterEach(() => vi.useRealTimers());

describe('PendingQueue', () => {
  it('retains the first inbound trace when the timer is rearmed outside that context', async () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const queue = new PendingQueue(20, flush);
    queue.block('chat');
    for (const traceId of ['first', 'second']) {
      await withTrace({ traceId }, async () => queue.push('chat', {} as NormalizedMessage));
    }
    queue.unblock('chat');
    vi.advanceTimersByTime(20);
    expect(flush).toHaveBeenCalledWith('chat', [{}, {}], 'first');
  });

  it('holds queued replies until overlapping runs have both released the scope', () => {
    vi.useFakeTimers();
    const flushed: string[] = [];
    const queue = new PendingQueue(20, (scope) => flushed.push(scope));
    queue.block('oc_group');
    queue.block('oc_group');
    queue.push('oc_group', {} as NormalizedMessage);

    vi.advanceTimersByTime(100);
    expect(flushed).toEqual([]);
    queue.unblock('oc_group');
    vi.advanceTimersByTime(100);
    expect(flushed).toEqual([]);
    queue.unblock('oc_group');
    vi.advanceTimersByTime(20);
    expect(flushed).toEqual(['oc_group']);
  });
});
