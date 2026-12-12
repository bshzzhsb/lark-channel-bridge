import * as p from '@clack/prompts';

import { spawnProcessSync } from '@/platform/spawn';

import { runCapture } from '../process';

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

const MANUAL_INSTALL_HINT = [
  'Manual install command:',
  `  ${BOLD}npm install -g @larksuite/cli${RESET}`,
  '',
  'Restart the current profile after installation; bridge will initialize lark-cli automatically.',
  '',
  'Docs: https://github.com/larksuite/cli',
].join('\n');

function printInstallFailedWarning(): void {
  console.error(
    [
      '',
      `${BOLD}╔════════════════════════════════════════════════════════════════╗${RESET}`,
      `${BOLD}║  lark-cli auto-install failed                                 ║${RESET}`,
      `${BOLD}╚════════════════════════════════════════════════════════════════╝${RESET}`,
      '',
      'Possible causes: network unavailable, npm global install permission denied, or registry failure.',
      '',
      'Bridge will keep running, but the agent may be unable to use Feishu/Lark tools.',
      'Run manually:',
      '',
      `  ${BOLD}npm install -g @larksuite/cli${RESET}`,
      '',
      'Docs: https://github.com/larksuite/cli',
      'After installation, restart bridge or rerun the current start command.',
      '',
    ].join('\n'),
  );
}

function isLarkCliInstalled(): boolean {
  try {
    const result = spawnProcessSync('lark-cli', ['--version'], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

// 非交互启动只给出安装提示，避免后台进程自动安装全局依赖。
export async function ensureLarkCliInstalled(): Promise<boolean> {
  if (!isLarkCliInstalled()) {
    console.log(
      [
        '',
        'lark-cli is not installed',
        '',
        'lark-cli is the Feishu/Lark command-line tool. After installation, the agent can:',
        '  - send interactive cards and forms',
        '  - query calendars, docs, tasks, OKRs, and attendance',
        '  - use 200+ Feishu/Lark API commands',
        '',
      ].join('\n'),
    );

    // Non-TTY (daemon / launchd / nohup / CI): don't auto-install — users
    // running headless typically don't expect a long network install to fire
    // under them. Print manual hint and continue startup.
    if (!process.stdin.isTTY) {
      console.log(`(non-interactive mode; skipping auto-install)\n\n${MANUAL_INSTALL_HINT}\n`);
      return false;
    }

    p.intro('Setting up lark-cli');

    const sInstall = p.spinner();
    sInstall.start('Installing lark-cli');
    const installResult = await runCapture(
      'npm',
      ['install', '-g', '@larksuite/cli'],
      INSTALL_TIMEOUT_MS,
    );
    if (!installResult.success || !isLarkCliInstalled()) {
      sInstall.error('Install failed');
      if (installResult.output.trim()) {
        console.error(installResult.output);
      }
      p.outro('lark-cli installation did not complete');
      printInstallFailedWarning();
      return false;
    }
    sInstall.stop('Installed');
  }

  return true;
}
