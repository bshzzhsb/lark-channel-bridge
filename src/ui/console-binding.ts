export const CONSOLE_PORT = 8443;

export interface WebUiOptions {
  publicOrigin?: string;
}

// 外部代理负责 TLS 和监听。仅接受明确指定的 HTTPS 来源，不从请求头推断可信地址。
export function resolvePublicOrigin(value?: string): string | undefined {
  if (value === undefined) return;
  if (typeof value === 'string' && /^https:\/\/[^/?#@\\\s]+\/?$/.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    if (url.hostname && url.hostname !== '0.0.0.0') return url.origin;
  }
  throw new Error('--public-origin 必须是完整 HTTPS 来源，例如 https://192.168.1.10:8188');
}
