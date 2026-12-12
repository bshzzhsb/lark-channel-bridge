import { mergeProcessEnv, spawnProcess } from '@/platform/spawn';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunResult extends ExecResult {
  success: boolean;
  /** 安装和绑定诊断需要保留 stdout 与 stderr 的输出顺序。 */
  output: string;
}

export function runCapture(
  cmd: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawnProcess(cmd, args, {
      env: env ? mergeProcessEnv(process.env, env) : undefined,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // 用户 IM 单独解析 stdout，避免混入 stderr 的诊断信息。
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const combined: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      combined.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      combined.push(chunk);
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    function finish(code: number | null, error?: Error): void {
      clearTimeout(timer);
      resolve({
        code,
        timedOut,
        success: !timedOut && code === 0,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8') || (error ? String(error) : ''),
        output: Buffer.concat(combined).toString('utf8'),
      });
    }

    child.once('error', (error) => finish(null, error));
    // 等待管道关闭后再解析，避免进程退出时丢失最后一段 JSON。
    child.once('close', (code) => finish(code));
  });
}
