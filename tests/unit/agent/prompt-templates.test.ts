import { describe, expect, it } from 'vitest';

import { prefixBridgeSystemPrompt } from '@/agent/bridge-system-prompt';
import { buildMeetingPrompt } from '@/meeting/meeting-prompt';
import { renderPrompt } from '@/prompts/render';

describe('prompt templates', () => {
  it('substitutes only template fields and preserves literal replacement syntax', () => {
    const message = '{{system}} $& $1 {{message}}';
    const prompt = prefixBridgeSystemPrompt(message, { openId: 'ou_bot', name: 'a\n{{message}}' });
    expect(prompt).toContain('a\\n{{message}}');
    expect(prompt.endsWith(message)).toBe(true);
  });

  it('rejects missing and inherited fields', () => {
    expect(() => renderPrompt('{{name}}', {})).toThrow('Missing prompt variable: name');
    expect(() => renderPrompt('{{constructor}}', {})).toThrow('Missing prompt variable');
  });

  it('keeps meeting context ahead of the request and preserves text verbatim', () => {
    const prompt = buildMeetingPrompt({
      topic: '项目进展',
      transcript: ['第一条', '第二条 {{askedBy}}'],
      askedBy: '小明',
      question: '进度如何？',
    });
    expect(prompt).toContain('会议主题：项目进展');
    expect(prompt).toContain('第一条\n第二条 {{askedBy}}');
    expect(prompt).toContain('参会人「小明」在会中向你提问：\n进度如何？');
    expect(prompt.indexOf('第二条')).toBeLessThan(prompt.indexOf('进度如何'));
    expect(buildMeetingPrompt({ question: '问题', transcript: [] })).toContain('暂无字幕');
  });
});
