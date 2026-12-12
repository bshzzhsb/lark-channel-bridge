import { runCapture, type RunResult } from '../process';

const CONFIG_TIMEOUT_MS = 30_000;

export function runLarkConfig(
  profileArgs: string[],
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<RunResult> {
  return runCapture('lark-cli', [...profileArgs, 'config', ...args], CONFIG_TIMEOUT_MS, env);
}
