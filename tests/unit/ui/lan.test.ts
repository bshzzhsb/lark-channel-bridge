import { describe, expect, it } from 'vitest';

import { CONSOLE_PORT, resolvePublicOrigin } from '@/ui/console-binding';

describe('web console binding', () => {
  it('defaults to local HTTP and normalizes a configured proxy origin', () => {
    expect(CONSOLE_PORT).toBe(8443);
    expect(resolvePublicOrigin()).toBeUndefined();
    expect(resolvePublicOrigin('https://192.168.1.10:8188/')).toBe('https://192.168.1.10:8188');
    expect(resolvePublicOrigin('https://console.example:443')).toBe('https://console.example');
  });

  it.each(['', 'http://example.org', 'https://u@host', 'https://host/path', 'https://host#frag',
    'https://example.org?token=abc', 'https://0.0.0.0', 'https://host:65536'])('rejects %s', origin => {
    expect(() => resolvePublicOrigin(origin)).toThrow('--public-origin');
  });
});
