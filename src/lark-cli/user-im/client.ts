import { buildLarkChannelEnv } from '@/agent/lark-channel-env';
import { resolveAppPaths } from '@/config/app-paths';
import { log } from '@/core/logger';

import { parseCliJson } from '../output';
import { type ExecResult, runCapture } from '../process';

export interface UserImContext {
  profile: string;
  /** LARK_CHANNEL_HOME root; undefined = default. */
  rootDir?: string;
}

/** Runs `lark-cli` and captures stdout/stderr separately. Injectable for tests. */
export type LarkCliExec = (
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) => Promise<ExecResult>;

export const defaultExec: LarkCliExec = (args, env, timeoutMs) =>
  runCapture('lark-cli', args, timeoutMs, env);

export function larkCliEnv(ctx: UserImContext): NodeJS.ProcessEnv {
  const appPaths = resolveAppPaths({ rootDir: ctx.rootDir, profile: ctx.profile });
  return buildLarkChannelEnv({
    profile: appPaths.profile,
    rootDir: appPaths.rootDir,
    configPath: appPaths.configFile,
    larkCliConfigDir: appPaths.larkCliConfigDir,
    larkCliSourceConfigFile: appPaths.larkCliSourceConfigFile,
  });
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Recursively find a string value under one of `keys` (checked in order). */
export function pickString(obj: unknown, keys: string[], depth = 0): string | undefined {
  if (depth > 4 || !isRecord(obj)) return undefined;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v;
  }
  for (const v of Object.values(obj)) {
    const nested = pickString(v, keys, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

/** Recursively find the first string field whose key matches `re`. */
export function findString(obj: unknown, re: RegExp, depth = 0): string | undefined {
  if (depth > 4 || !isRecord(obj)) return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && re.test(k) && v.trim()) return v;
  }
  for (const v of Object.values(obj)) {
    const nested = findString(v, re, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Pull the result array out of lark-cli's envelope. The real shape is
 * `{ ok, data: { chats: [...] } }` (or `data.items` / a top-level array); we
 * check the top level and one level under `data` for common list keys.
 */
export function extractArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (!isRecord(v)) return [];
  const keys = [
    'items',
    'chats',
    'list',
    'invalid_id_list',
    'not_existed_id_list',
    'pending_approval_id_list',
  ];
  for (const container of [v, v.data]) {
    if (Array.isArray(container)) return container;
    if (isRecord(container)) {
      for (const key of keys) {
        if (Array.isArray(container[key])) return container[key] as unknown[];
      }
    }
  }
  return [];
}

export function cliError(r: ExecResult, prefix: string): string {
  if (r.timedOut) return `${prefix}：命令超时`;
  // lark-cli's error JSON can land on stdout OR stderr; parse whichever has it
  // and pull the nested error message rather than dumping the raw blob.
  const json = parseCliJson(r.stdout) ?? parseCliJson(r.stderr);
  const firstLine = (s: string): string | undefined => s.trim().split('\n')[0]?.trim() || undefined;
  const detail =
    findString(json, /message|reason/i) ??
    firstLine(r.stderr) ??
    firstLine(r.stdout) ??
    `退出码 ${r.code}`;
  log.warn('user-im', 'lark-cli-error', { detail });
  return `${prefix}：${detail}`;
}
