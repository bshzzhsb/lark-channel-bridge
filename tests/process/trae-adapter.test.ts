import { afterEach, describe, expect, it, vi } from 'vitest';

import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listTraeThreadHistory } from '@/session/history/trae';

import { type FakeTraeOptions, writeFakeTrae } from '../helpers/fake-trae';

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(options: FakeTraeOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'trae-process-'));
  roots.push(dir);
  return { dir: await realpath(dir), ...await writeFakeTrae(dir, options) };
}
describe('TRAE native history', () => {
  it('waits for initialize, sends initialized, filters the cwd, and preserves TRAE env', async () => {
    const f = await fixture({ history: { data: [
      { id: 'older', cwd: '/repo', createdAt: 1, updatedAt: 10, source: 'exec', preview: 'older' },
      { id: 'outside', cwd: '/other', updatedAt: 40, preview: 'must not be exposed' },
      { id: 'newer', cwd: '/repo', createdAt: 2, updatedAt: 20, source: 'cli', preview: 'newer' },
    ] } });
    vi.stubEnv('TRAE_HOME', '/custom/trae');
    const history = await listTraeThreadHistory({ binary: f.binary, cwd: '/repo', limit: 1 });
    expect(history.map((e) => e.threadId)).toEqual(['newer']);
    const record = JSON.parse(await readFile(f.recordPath, 'utf8'));
    expect(record.argv).toEqual(['app-server', '--listen', 'stdio://']);
    expect(record.env.TRAE_HOME).toBe('/custom/trae');
    expect(record.requests.map((r: { method: string }) => r.method)).toEqual(['initialize', 'initialized', 'thread/list']);
    expect(record.requests[2].params).toMatchObject({ cwd: '/repo', archived: false, sortKey: 'updated_at' });
  });

  it.each([{ initError: true }, { historyError: true }, { history: { invalid: [] } }])('rejects failed initialization or malformed history: %j', async (options) => {
    const f = await fixture(options);
    await expect(listTraeThreadHistory({ binary: f.binary, cwd: '/repo', limit: 2 })).rejects.toThrow();
  });

  it('bounds history startup time', async () => {
    const f = await fixture();
    await expect(listTraeThreadHistory({ binary: f.binary, cwd: '/repo', limit: 2, timeoutMs: 1 }))
      .rejects.toMatchObject({ code: 'timeout' });
  });
});
