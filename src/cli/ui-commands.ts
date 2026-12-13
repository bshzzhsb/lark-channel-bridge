import { type Command, Option } from 'commander';

import { CONSOLE_PORT } from '@/ui/console-binding';

import { restartUi, runUi, serveUi, startUi, stopUi } from './commands/ui';

export function registerUi(program: Command) {
  const ui = program.command('ui').description('Manage the web console');
  const origin = () => new Option('--public-origin <url>', 'allow the HTTPS origin of an external reverse proxy');
  const network = () => new Option('--network', 'use the configured HTTPS URL');

  ui.command('start')
    .description(`Start or reuse the HTTP console on 127.0.0.1:${CONSOLE_PORT}`)
    .addOption(origin())
    .action(startUi);
  ui.command('restart')
    .description('Restart the console or start it if stopped, keeping bots running')
    .addOption(origin())
    .option('--rotate-token', 'issue a fresh access token and invalidate old console links')
    .action(restartUi);
  ui.command('stop').description('Stop the console without stopping bots').action(stopUi);
  ui.command('serve', { hidden: true })
    .addOption(origin())
    .addOption(new Option('--inherit-token').hideHelp())
    .action(serveUi);

  // 默认打开浏览器，旧脚本的 ui --print 和 --profile 仍可使用。
  ui.command('open', { isDefault: true })
    .description('Open the running console in a browser')
    .addOption(network())
    .addOption(new Option('--print').hideHelp())
    .addOption(new Option('--profile <name>').hideHelp())
    .action(runUi);
  ui.command('url')
    .description('Print the console URL including its access token')
    .addOption(network())
    .action(opts => runUi({ network: opts.network, print: true }));

  // 兼容旧版启动脚本，帮助和新进程均使用 ui 子命令。
  const legacy = program.command('web-ui', { hidden: true }).addOption(origin()).action(startUi);
  legacy.command('stop').action(stopUi);
}
