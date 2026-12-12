import { afterEach, describe, expect, it, vi } from 'vitest';

import { CotClient } from '@/bot/cot';
import type { CotEvent } from '@/bot/cot/types';

const ref = { cotId: 'cot', messageId: 'message' };

function makeClient() {
  const client = new CotClient({ tenant: 'feishu', appId: 'app', appSecret: 'secret' });
  vi.spyOn(client, 'tenantToken').mockResolvedValue('test-token');
  return client;
}

function makeEvents(count: number): CotEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    event_type: 'TEXT_MESSAGE_CONTENT',
    content: JSON.stringify({ messageId: 'text', delta: 'private text' }),
    timestamp: 1700000000000 + index,
  }));
}

describe('CoT update requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends up to 50 events at a time, waiting for each response before proceeding', async () => {
    const client = makeClient();
    const events = makeEvents(101);
    const batches: CotEvent[][] = [];
    let inFlight = false;
    vi.spyOn(client, 'request').mockImplementation(async (_path, init) => {
      expect(inFlight).toBe(false);
      inFlight = true;
      await Promise.resolve();
      batches.push(JSON.parse(String(init?.body)).events);
      inFlight = false;
      return {};
    });

    await client.update(ref, events);
    expect(batches.map((b) => b.length)).toEqual([50, 50, 1]);
    expect(batches.flat()).toEqual(events);
  });

  it('identifies the rejected batch and validation field without logging event contents or credentials', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 99992402,
            msg: 'field validation failed app_secret=sensitive',
            error: {
              log_id: 'log123',
              field_violations: [{ field: 'events[1].timestamp', value: 'private text' }],
            },
          }),
          { status: 400 },
        ),
      );
    vi.stubGlobal('fetch', fetch);

    const failure = await makeClient()
      .update(ref, makeEvents(108))
      .catch((err: Error) => err);
    expect(failure).toBeInstanceOf(Error);
    const detail = String(failure);
    for (const part of [
      'HTTP 400',
      '99992402',
      'field validation failed',
      'events[1].timestamp',
      'log123',
      'batch=2',
      'events=50',
    ]) {
      expect(detail).toContain(part);
    }
    expect(detail).not.toMatch(/sensitive|private text/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retains the HTTP status and request ID on a non-JSON failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('private text', {
          status: 502,
          headers: { 'x-tt-logid': 'req123' },
        }),
      ),
    );
    await expect(makeClient().update(ref, makeEvents(1))).rejects.toThrow(/HTTP 502.*req123/);
  });
});
