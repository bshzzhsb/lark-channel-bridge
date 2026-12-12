import { describe, expect, it } from 'vitest';

import { parseCliJson } from '@/lark-cli/output';
import { runCapture } from '@/lark-cli/process';

describe('lark-cli command output', () => {
  it('keeps diagnostics separate from JSON and preserves split UTF-8 characters', async () => {
    const result = await runCapture(
      process.execPath,
      [
        '-e',
        `
      const bytes = Buffer.from('{"name":"飞书"}');
      process.stdout.write(bytes.subarray(0, 10));
      setTimeout(() => {
        process.stderr.write('notice');
        process.stdout.write(bytes.subarray(10));
      }, 20);
    `,
      ],
      5000,
    );

    expect(result.success).toBe(true);
    expect(result.stderr).toBe('notice');
    expect(parseCliJson(result.stdout)).toEqual({ name: '飞书' });
    expect(result.output).toContain('notice');
    expect(result.output).toContain('{"name":"');
  });

  it('accepts metadata around configuration and chat responses', () => {
    expect(parseCliJson('[INFO] config path\n{"users":[]}\nupdate available')).toEqual({ users: [] });
    expect(parseCliJson('[INFO] notice\n[{"id":1}]\nupdated')).toEqual([{ id: 1 }]);
    expect(parseCliJson('no JSON')).toBeUndefined();
  });
});
