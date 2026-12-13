#!/usr/bin/env node
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('lark-channel-bridge requires Node.js >= 24.0.0.');
  process.exit(1);
}
await import('../dist/cli.js');
