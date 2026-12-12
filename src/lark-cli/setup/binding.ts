import type { AppPaths } from '@/config/app-paths';
import { type LarkCliIdentityPreset } from '@/config/profile/schema';
import { withLegacyLarkCliSourceOverlay } from '@/lark-cli/legacy-source-overlay';

import { parseJson } from '../output';
import type { RunResult } from '../process';
import { runLarkConfig } from './config';

export async function bindLarkCliWithCompatibility(
  profileArgs: string[],
  larkChannelEnv: NodeJS.ProcessEnv | undefined,
  appPaths: AppPaths | undefined,
  privateBinding: boolean,
  identityPreset: LarkCliIdentityPreset,
): Promise<RunResult> {
  const bind = () =>
    runLarkConfig(
      profileArgs,
      ['bind', '--source', 'lark-channel', '--identity', identityPreset],
      larkChannelEnv,
    );
  const directResult = await bind();
  if (directResult.success) return directResult;

  if (
    privateBinding &&
    appPaths &&
    shouldUseLegacyLarkChannelSourceOverlay(directResult.output, appPaths)
  ) {
    // 旧版读取固定配置路径，临时切换配置后重试同一条绑定命令。
    return withLegacyLarkCliSourceOverlay(appPaths.configFile, appPaths.larkCliSourceConfigFile, bind);
  }
  return directResult;
}

export function printBindFailedWarning(result: RunResult, appPaths?: AppPaths): void {
  const profile = appPaths?.profile;
  const tooOld = isUnsupportedLarkChannelSource(result.output);
  const lines = tooOld
    ? [
        'The installed lark-cli does not support the lark-channel source required by bridge auto-configuration.',
        'Bridge will keep listening for messages, but the agent cannot use lark-cli to call Feishu/Lark APIs.',
        '',
        'Recovery:',
        '  1. Install a lark-cli build that supports the lark-channel source.',
        `  2. ${restartInstruction(profile)}`,
      ]
    : [
        'Bridge will keep listening for messages, but this profile did not finish lark-cli configuration.',
        'Impact: the agent may be unable to send messages, send cards, or call Feishu/Lark APIs through lark-cli.',
        '',
        'Recovery:',
        `  1. ${restartInstruction(profile)}`,
        '  2. If it still fails, check that this profile has a valid App Secret and that the lark-cli config directory is writable.',
      ];
  console.log(
    ['', ...lines, '', 'Diagnostic details:', formatDiagnosticOutput(result.output), ''].join('\n'),
  );
}

function restartInstruction(profile?: string): string {
  const suffix = profile ? ` --profile ${profile}` : '';
  return `Restart the current profile: lark-channel-bridge restart${suffix}; for foreground runs, press Ctrl+C and rerun lark-channel-bridge run${suffix}.`;
}

function shouldUseLegacyLarkChannelSourceOverlay(output: string, appPaths: AppPaths): boolean {
  if (isUnsupportedLarkChannelSource(output)) return false;
  if (!outputMentionsPath(output, appPaths.configFile)) return false;
  return (
    /accounts\.app\.id missing in /i.test(output) ||
    /cannot read .*config\.json/i.test(output) ||
    /no such file or directory/i.test(output)
  );
}

function outputMentionsPath(output: string, path: string): boolean {
  if (output.includes(path)) return true;
  return output.includes(JSON.stringify(path).slice(1, -1));
}

function isUnsupportedLarkChannelSource(output: string): boolean {
  return (
    /unknown flag:\s*--source/i.test(output) ||
    /unknown command ["']?bind["']?/i.test(output) ||
    /invalid --source[^-\n]*lark-channel/i.test(output) ||
    /unsupported source:\s*lark-channel/i.test(output) ||
    (/invalid --source[^-\n]*lark-channel/i.test(output) && /valid values:\s*\S+/i.test(output))
  );
}

function formatDiagnosticOutput(output: string): string {
  const trimmed = output.trim();
  if (!trimmed) return '(lark-cli did not print error details)';
  if (/unknown flag:\s*--source/i.test(trimmed) || /unknown command ["']?bind["']?/i.test(trimmed)) {
    return 'lark-cli does not support `config bind --source lark-channel`.';
  }
  const parsed = parseJson(trimmed);
  if (parsed !== undefined) {
    return JSON.stringify(stripLarkCliNotices(parsed), null, 2);
  }
  const lines = trimmed.split(/\r?\n/).filter((line) => !isLarkCliUpdateNoticeLine(line));
  return lines.join('\n').trim() || '(lark-cli did not print error details)';
}

function stripLarkCliNotices(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripLarkCliNotices);
  if (!value || typeof value !== 'object') return value;
  const cleaned: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '_notice') continue;
    cleaned[key] = stripLarkCliNotices(child);
  }
  return cleaned;
}

function isLarkCliUpdateNoticeLine(line: string): boolean {
  return (
    /_notice/i.test(line) ||
    (/lark-cli/i.test(line) && /(update|upgrade|latest|newer|npm\s+install)/i.test(line)) ||
    /\b(current|latest)\s+version\b/i.test(line)
  );
}
