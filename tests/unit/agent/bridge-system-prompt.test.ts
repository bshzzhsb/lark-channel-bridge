import { describe, expect, it } from 'vitest';

import {
  BRIDGE_SYSTEM_PROMPT,
  buildBridgeSystemPrompt,
  prefixBridgeSystemPrompt,
} from '@/agent/bridge-system-prompt';

describe('bridge system prompt', () => {
  it('keeps profile and authorization boundaries in the shared prompt', () => {
    expect(BRIDGE_SYSTEM_PROMPT).toContain('LARKSUITE_CLI_CONFIG_DIR');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('禁止绕回本机配置');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('bridge_context.chatType');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('禁止在群里发送授权链接');
    expect(BRIDGE_SYSTEM_PROMPT).not.toMatch(/lark-cli (config|auth login)|danger-full-access/);
  });

  it('requires signed card callbacks and uses the serialized context keys', () => {
    expect(BRIDGE_SYSTEM_PROMPT).toContain('bridge_context.chatId');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('__bridge_cb: true');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('bridge_token');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('无法签名时改用展示卡');
    expect(BRIDGE_SYSTEM_PROMPT).not.toMatch(/bridge_context\.chat_|<quoted_message>/);
  });

  it('points self-identification at the bridge_context botOpenId field', () => {
    expect(BRIDGE_SYSTEM_PROMPT).toContain('botOpenId');
  });

  it('documents the senderType and mentions context fields', () => {
    expect(BRIDGE_SYSTEM_PROMPT).toContain('senderType');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('mentions');
  });

  it('tells the agent not to mimic the batch sender annotation format', () => {
    expect(BRIDGE_SYSTEM_PROMPT).toContain('[名字 (user|bot)]');
    expect(BRIDGE_SYSTEM_PROMPT).toContain('不要模仿');
  });
});

describe('buildBridgeSystemPrompt', () => {
  it('returns the base prompt unchanged when no identity is available', () => {
    expect(buildBridgeSystemPrompt(undefined)).toBe(BRIDGE_SYSTEM_PROMPT);
  });

  it('appends a concrete identity line with open_id and name', () => {
    const prompt = buildBridgeSystemPrompt({ openId: 'ou_bot_self', name: '助手' });
    expect(prompt.startsWith(BRIDGE_SYSTEM_PROMPT)).toBe(true);
    expect(prompt).toContain('ou_bot_self');
    expect(prompt).toContain('助手');
  });

  it('appends the identity line even when the bot name is missing', () => {
    const prompt = buildBridgeSystemPrompt({ openId: 'ou_bot_self' });
    expect(prompt).toContain('ou_bot_self');
  });
});

describe('prefixBridgeSystemPrompt', () => {
  it('prefixes the identity-aware system prompt before the user message', () => {
    const prompt = prefixBridgeSystemPrompt('hello world', { openId: 'ou_bot_self' });
    expect(prompt).toContain('ou_bot_self');
    expect(prompt.indexOf('ou_bot_self')).toBeLessThan(prompt.indexOf('## user_message'));
    expect(prompt.endsWith('hello world')).toBe(true);
  });

  it('keeps working without an identity', () => {
    const prompt = prefixBridgeSystemPrompt('hello world', undefined);
    expect(prompt.startsWith(BRIDGE_SYSTEM_PROMPT)).toBe(true);
    expect(prompt.endsWith('hello world')).toBe(true);
  });
});
