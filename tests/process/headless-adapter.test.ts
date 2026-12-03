import { afterEach, describe, expect, it, vi } from 'vitest';

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HeadlessAdapter } from '@/agent/headless/adapter';
import type { AgentEvent } from '@/agent/types';
import { detectInstalledAgents } from '@/cli/agent-detection';
import { type HeadlessAgentKind, localAgents } from '@/config/agent-kinds';
import { agentKindFromString, loadRootConfig } from '@/config/profile-store';
import { createRuntimeAgent } from '@/runtime/agent-runtime';
import { onboardState, writeNewProfile } from '@/ui/onboard';

const roots: string[] = [];
const threadId = 'bridge-session-1';

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const doubaoResult = { type: 'result', subtype: 'success', session_id: threadId, result: { type: 'text', content: 'Hello' } };
const agyResult = { event: 'result', result: { status: 'SUCCESS', conversation_id: threadId, response: 'Hello', usage: { input_tokens: 3, thinking_tokens: 1 } } };
const successfulEvents = {
  doubao: [
    { type: 'system', subtype: 'init', session_id: threadId },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { path: 'README.md' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content: [{ type: 'text', text: 'read result' }] }] } },
    { type: 'stream_event', message_id: 'msg-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } },
    { type: 'assistant', message: { id: 'msg-1', content: [{ type: 'text', text: 'Hello' }] } },
    doubaoResult,
  ],
  agy: [
    { event: 'init', conversation_id: threadId },
    { event: 'step_update', step_update: { conversation_id: threadId, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file' } },
    { event: 'step_update', step_update: { conversation_id: threadId, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', tool_info: { output: 'read result' } } },
    { event: 'step_update', step_update: { conversation_id: threadId, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Hel' } },
    { event: 'step_update', step_update: { conversation_id: threadId, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'lo' } },
    agyResult,
  ],
};

describe.each(['doubao', 'agy'] as const)('%s bridge adapter', (kind) => {
  it('detects custom paths and persists Web-created profiles for the shared runtime', async () => {
    const f = await fakeCli(kind);
    vi.stubEnv(localAgents[kind].binaryEnv, f.binary);

    expect(agentKindFromString(`${kind}-cli`)).toBe(kind);
    expect(await detectInstalledAgents()).toContainEqual({ kind, binaryPath: f.binary });
    expect((await onboardState(f.root)).detectedAgents).toContain(kind);
    await writeNewProfile({
      profile: 'work', agentKind: kind, appId: 'cli_work', appSecret: 'secret', tenant: 'feishu', workspace: f.root,
    }, f.root);
    const stored = await loadRootConfig(join(f.root, 'config.json'));
    const profile = stored?.profiles.work;
    expect(profile).toMatchObject({ agentKind: kind, [kind]: { binaryPath: f.binary } });
    if (!profile) throw new Error('expected saved profile');
    const adapter = createRuntimeAgent(profile, { profileDir: f.root });
    expect(adapter.id).toBe(kind);
    expect(await adapter.checkAvailability?.()).toMatchObject({ ok: true });
  });

  it('streams text once, forwards tool progress, and resumes by exact ID', async () => {
    const f = await fakeCli(kind, { events: successfulEvents[kind] });
    const adapter = new HeadlessAdapter(kind, {
      binary: f.binary, larkChannel: { profile: 'work', rootDir: f.root, larkCliConfigDir: join(f.root, 'lark-cli') },
    });
    adapter.setBotIdentity({ openId: 'ou_bridge_bot' });
    const run = adapter.run({
      runId: 'resumed', cwd: f.root, prompt: 'user prompt\nwith two lines', threadId,
      model: 'CLI model', sandbox: 'danger-full-access',
    });
    const events = await collect(run.events);
    expect(events.filter((e) => e.type === 'text').map((e) => e.delta)).toEqual(['Hel', 'lo']);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', threadId }),
      expect.objectContaining({ type: 'tool_use' }),
      expect.objectContaining({ type: 'tool_result', output: 'read result', isError: false }),
      { type: 'done', threadId, terminationReason: 'normal' },
    ]));
    if (kind === 'agy') expect(events).toContainEqual(expect.objectContaining({ type: 'usage', inputTokens: 3, reasoningOutputTokens: 1 }));
    expect(await run.waitForExit(100)).toBe(true);
    const record = JSON.parse(await readFile(f.recordPath, 'utf8'));
    expect(record).toMatchObject({ profile: 'work', larkCliConfig: join(f.root, 'lark-cli') });
    if (kind === 'doubao') {
      expect(record.argv).toEqual(['-C', f.root, '--output-format', 'stream-json', '--model', 'CLI model', '--resume', threadId, '-p', '-']);
    } else {
      expect(record.argv).toEqual(['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', 'CLI model', '--conversation', threadId]);
    }
    const prompt = kind === 'doubao' ? record.stdin : JSON.parse(record.stdin).message.content;
    expect(prompt).toContain('ou_bridge_bot');
    expect(prompt).toContain('user prompt\nwith two lines');
  });

  it('detects missing stream capabilities and rejects restricted access before spawn', async () => {
    const f = await fakeCli(kind, { help: 'Legacy CLI' });
    const adapter = new HeadlessAdapter(kind, { binary: f.binary });
    expect(await adapter.checkAvailability()).toMatchObject({
      ok: false, diagnostic: { agentId: kind, code: 'agent-capability-unsupported' },
    });
    expect(() => adapter.run({ runId: 'restricted', cwd: f.root, prompt: 'hello', sandbox: 'read-only' })).toThrow(/full access/);
    await expect(readFile(f.recordPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('interrupts a running child and waits for exit', async () => {
    const f = await fakeCli(kind, { events: successfulEvents[kind].slice(0, 1), hang: true });
    const run = new HeadlessAdapter(kind, { binary: f.binary }).run({
      runId: 'stoppable', cwd: f.root, prompt: 'hello', sandbox: 'danger-full-access', stopGraceMs: 200,
    });
    const events = run.events[Symbol.asyncIterator]();
    expect((await events.next()).value).toMatchObject({ type: 'system', threadId });
    await run.stop();
    expect((await events.next()).value).toMatchObject({ type: 'done', terminationReason: 'interrupted' });
    expect(await run.waitForExit(200)).toBe(true);
  });
});

it.each([
  { kind: 'doubao', events: [doubaoResult], exitCode: 3, message: /exited with code 3/ },
  { kind: 'doubao', events: [], exitCode: 0, message: /返回任务结果前退出/ },
  { kind: 'doubao', events: [{ type: 'result', subtype: 'error', is_error: true, result: { content: '会话不存在' } }], exitCode: 1, message: /\/new/ },
  { kind: 'doubao', events: [{ type: 'result', subtype: 'error', is_error: true, result: { content: '尚未登录' } }], exitCode: 1, message: /doubao login/ },
  { kind: 'agy', events: [{ event: 'result', result: { status: 'ERROR', error: 'Permission denied' } }], exitCode: 1, message: /工具审批/ },
  { kind: 'agy', events: [{ event: 'result', result: { status: 'ERROR', error: 'Eligibility check failed' } }], exitCode: 1, message: /Eligibility check failed/ },
  { kind: 'agy', events: [{ ...agyResult, result: { ...agyResult.result, conversation_id: 'wrong-id' } }], exitCode: 0, message: /\/new/ },
] as const)('surfaces a $kind failure without a success event ($message)', async ({ kind, events, exitCode, message }) => {
  const f = await fakeCli(kind, { events, exitCode });
  const run = new HeadlessAdapter(kind, { binary: f.binary }).run({
    runId: 'failed', cwd: f.root, prompt: 'hello', sandbox: 'danger-full-access', threadId,
  });
  const terminal = (await collect(run.events)).filter((e) => e.type === 'done' || e.type === 'error');
  expect(terminal).toEqual([{ type: 'error', message: expect.stringMatching(message), terminationReason: 'failed' }]);
});

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const result: AgentEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}

async function fakeCli(kind: HeadlessAgentKind, options: { events?: readonly unknown[]; help?: string; exitCode?: number; hang?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'bridge-headless-proc-'));
  roots.push(root);
  const script = join(root, `${kind}.cjs`);
  const binary = process.platform === 'win32' ? join(root, `${kind}.CMD`) : script;
  const recordPath = join(root, 'run.json');
  const help = kind === 'doubao' ? '-p - --output-format stream-json --resume' : '--input-format --output-format stream-json --conversation';
  await writeFile(script, `#!${process.execPath}
const fs = require('node:fs');
const argv = process.argv.slice(2);
const options = ${JSON.stringify(options)};
if (argv[0] === '--version') console.log('1.0.0');
else if (argv[0] === '--help') console.log(options.help ?? ${JSON.stringify(help)});
else {
  let stdin = '';
  process.stdin.setEncoding('utf8').on('data', (chunk) => { stdin += chunk; });
  process.stdin.on('end', () => {
    fs.writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
      argv, stdin, profile: process.env.LARK_CHANNEL_PROFILE, larkCliConfig: process.env.LARKSUITE_CLI_CONFIG_DIR,
    }));
    for (const event of options.events ?? []) console.log(JSON.stringify(event));
    if (options.hang) setInterval(() => {}, 1000);
    else process.exitCode = options.exitCode ?? 0;
  });
}
`, { mode: 0o755 });
  if (process.platform === 'win32') await writeFile(binary, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  return { root, binary, recordPath };
}
