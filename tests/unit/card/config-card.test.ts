import { describe, expect, it } from 'vitest';

import { configFormCard, type ConfigFormOpts } from '@/card/config';

const base: ConfigFormOpts = {
  agentKind: 'claude',
  mode: 'personal',
  model: 'default',
  messageReply: 'markdown',
  dmReplyPlacement: 'conversation',
  groupReplyPlacement: 'thread',
  showToolCalls: false,
  cotMessages: 'off',
  maxConcurrentRuns: 1,
  runIdleTimeoutMinutes: 0,
  requireMentionInGroup: false,
  larkCliIdentity: 'bot-only',
  allowedUsers: [],
  allowedChats: [],
  admins: [],
  knownChats: [],
};

describe('configFormCard console URL', () => {
  it('shows the web console URL when one is running', () => {
    const url = 'http://127.0.0.1:53219/?token=abc123';
    const card = configFormCard({ ...base, consoleUrl: url });
    expect(JSON.stringify(card)).toContain(url);
    expect(JSON.stringify(card)).toContain('Web 控制台');
  });

  it('omits the console section when no console is running', () => {
    const card = configFormCard(base);
    expect(JSON.stringify(card)).not.toContain('Web 控制台');
  });

  it('offers separate reply placement choices for direct messages and groups', () => {
    const card = JSON.stringify(configFormCard(base));
    expect(card).toContain('dm_reply_placement');
    expect(card).toContain('group_reply_placement');
    expect(card).toContain('私聊回复位置');
    expect(card).toContain('普通群回复位置');
  });
});

it('disables new model IDs for an empty ACP catalog while preserving saved settings', () => {
  const discovery = {
    protocol: 'acp' as const,
    models: [],
    options: [],
    imageInput: false,
    sessionResume: false,
    sessionList: false,
    sessionFork: false,
  };
  const card = JSON.stringify(configFormCard({ ...base, agentKind: 'trae', discovery }));
  expect(card).toContain('ACP 未返回模型列表');
  expect(card).not.toContain('"name":"model"');

  const saved = JSON.stringify(configFormCard({ ...base, agentKind: 'trae', discovery, model: 'beta' }));
  expect(saved).toContain('"initial_option":"beta"');
  expect(saved).not.toContain('custom_model');
});
