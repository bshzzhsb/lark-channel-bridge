import type { ProviderConfig, SecretRef, SecretsConfig } from '@/config/schema';

import { asRecord } from '../api/input';
import { HttpError } from '../http';

const hidden = '••••••';
const sources = ['env', 'file', 'exec'];
const sensitive = ['command', 'args', 'env'] as const;

// 命令、参数和环境可能含密钥。占位符只允许原位置保留，不能复制到其他提供方。
export function providerView(config?: SecretsConfig) {
  if (!config) return null;
  const view = structuredClone(config);
  for (const provider of Object.values(view.providers ?? {})) {
    for (const key of sensitive) {
      if (provider[key] !== undefined) Object.assign(provider, { [key]: hidden });
    }
  }
  return view;
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new HttpError(400, '请检查密钥来源、提供方名称和参数类型');
}

function name(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !Object.hasOwn(Object.prototype, value);
}

export function parseReference(input: unknown): SecretRef {
  const ref = asRecord(input);
  check(typeof ref.source === 'string' && sources.includes(ref.source) && name(ref.id));
  check(ref.provider === undefined || name(ref.provider));
  return { source: ref.source as SecretRef['source'], id: ref.id, provider: ref.provider };
}

function parseProvider(value: unknown, current?: ProviderConfig): ProviderConfig {
  const raw = { ...asRecord(value) };
  check(typeof raw.source === 'string' && sources.includes(raw.source));
  const fields = ['source', 'allowlist', 'path', 'passEnv', 'noOutputTimeoutMs', 'maxOutputBytes', ...sensitive];
  check(Object.keys(raw).every((key) => fields.includes(key)));
  for (const key of sensitive) {
    if (raw[key] !== hidden) continue;
    check(current?.[key] !== undefined && raw.source === current.source);
    raw[key] = current[key];
  }
  for (const key of ['allowlist', 'args', 'passEnv']) {
    const list = raw[key];
    check(list === undefined || (Array.isArray(list) && list.every((v) => typeof v === 'string')));
  }
  for (const key of ['noOutputTimeoutMs', 'maxOutputBytes']) {
    const n = raw[key];
    check(n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n > 0));
  }
  check(raw.path === undefined || typeof raw.path === 'string');
  check(raw.command === undefined || typeof raw.command === 'string');
  if (raw.source === 'exec') check(name(raw.command));
  if (raw.env !== undefined) check(Object.values(asRecord(raw.env)).every((v) => typeof v === 'string'));
  return raw as unknown as ProviderConfig;
}

export function parseProviders(input: unknown, current?: SecretsConfig): SecretsConfig | undefined {
  if (input === null) return undefined;
  const raw = asRecord(input);
  check(Object.keys(raw).every((key) => key === 'providers' || key === 'defaults'));
  const providers: Record<string, ProviderConfig> = {};
  if (raw.providers !== undefined) {
    for (const [key, value] of Object.entries(asRecord(raw.providers))) {
      check(name(key));
      providers[key] = parseProvider(value, current?.providers?.[key]);
    }
  }
  const defaults = raw.defaults === undefined ? {} : asRecord(raw.defaults);
  for (const [source, key] of Object.entries(defaults)) {
    check(sources.includes(source) && name(key) && providers[key]?.source === source);
  }
  return { providers, defaults };
}

export function checkReference(ref: SecretRef, config?: SecretsConfig) {
  const key = ref.provider ?? config?.defaults?.[ref.source] ?? 'default';
  const provider = config?.providers?.[key];
  if (ref.provider || ref.source === 'exec' || provider) check(provider?.source === ref.source);
}
