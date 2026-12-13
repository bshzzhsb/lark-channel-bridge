import { describe, expect, it } from 'vitest';

import type { ConfigView, ProfileInfo } from '../../../web/src/lib/types';
import { dirtySummary, hasChanges, requiresRestart, settingsPayload, syncRuntime } from '../../../web/src/views/config/draft';
import { groupProfiles, selectProfile } from '../../../web/src/views/profiles/navigation';

const profiles: ProfileInfo[] = [
  { name: 'backend', agentKind: 'codex', running: false, active: false },
  { name: 'personal', agentKind: 'claude', running: true, active: true },
  { name: 'frontend', agentKind: 'codex', running: true, active: false },
];

describe('console navigation', () => {
  it('groups only configured agents in catalog order and preserves profile order within each group', () => {
    const groups = groupProfiles(profiles);
    expect(groups.map((g) => g.kind)).toEqual(['claude', 'codex']);
    expect(groups[1]?.profiles.map((p) => p.name)).toEqual(['backend', 'frontend']);
    expect(groupProfiles([])).toEqual([]);
  });

  it('prefers a selected profile over the CLI default and handles missing or empty profiles', () => {
    expect(selectProfile(profiles, 'frontend')).toBe(profiles[2]);
    expect(selectProfile(profiles)).toBe(profiles[1]);
    expect(selectProfile(profiles, 'gone')).toBe(profiles[1]);
    expect(selectProfile(profiles.filter((p) => !p.active))).toBe(profiles[0]);
    expect(selectProfile([])).toBeUndefined();
  });
});

const saved: ConfigView = {
  profile: 'personal', agentKind: 'claude', mode: 'personal', model: '', live: false,
  messageReply: 'markdown', dmReplyPlacement: 'conversation', groupReplyPlacement: 'thread',
  showToolCalls: false, cotMessages: 'off', maxConcurrentRuns: 3, runIdleTimeoutMinutes: 0,
  requireMentionInGroup: true, larkCliIdentity: 'bot-only',
  meeting: {
    enabled: false, autoJoinOnInvite: false, transcript: { keep: 100, stabilizeMs: 500 },
    respondIn: 'meeting', trigger: 'bot', pollIntervalMs: 5000, summaryOnEnd: false, summaryTarget: 'owner',
  },
  access: { admins: [], allowedUsers: [], allowedChats: [], chatRequireMention: {} },
};

describe('console settings drafts', () => {
  it('guards unsaved settings on either tab and clears the guard after reverting', () => {
    expect(hasChanges(saved, { ...saved, model: 'custom' })).toBe(true);
    const meeting = { ...saved.meeting, transcript: { ...saved.meeting.transcript, keep: 200 } };
    expect(hasChanges(saved, { ...saved, meeting })).toBe(true);
    expect(hasChanges(saved, { ...saved, reasoningEffort: '', agentOptions: {} })).toBe(false);
  });

  it('excludes immediate access changes and live state from unsaved settings and the save request', () => {
    const latest = { ...saved, live: true, access: { ...saved.access, admins: ['ou_owner'] } };
    expect(hasChanges(saved, latest)).toBe(false);
    expect(settingsPayload(latest)).not.toHaveProperty('access');
    expect(settingsPayload(latest)).not.toHaveProperty('live');
    const draft = { ...saved, model: 'custom', meeting: { ...saved.meeting, enabled: true } };
    expect(syncRuntime(draft, latest)).toEqual({ ...draft, live: true, access: latest.access });
  });

  it('sends edited execution fields across tabs and omits untouched permissions', () => {
    const original: ConfigView = { ...saved, workspace: '/project', agentStopGraceMs: 5000,
      permissions: { defaultAccess: 'workspace', maxAccess: 'full' } };
    const draft = { ...original, workspace: '/other', agentStopGraceMs: 3000 };
    expect(hasChanges(original, draft)).toBe(true);
    const payload = settingsPayload(draft, original);
    expect(payload).toMatchObject({ workspace: '/other', agentStopGraceMs: 3000 });
    expect(payload).not.toHaveProperty('permissions');
    expect(hasChanges(original, { ...draft, workspace: '/project', agentStopGraceMs: 5000 })).toBe(false);
  });

  it('tracks attachment edits while preserving the saved snapshot', () => {
    const attachments = { maxBytes: 100, maxFileBytes: 80, imageMaxBytes: 80, maxCount: 3,
      cacheMaxBytes: 500, cacheTtlMs: 5000 };
    const original = { ...saved, attachments };
    const draft = { ...original, attachments: { ...attachments, cacheTtlMs: 1000 } };
    expect(settingsPayload(draft, original).attachments?.cacheTtlMs).toBe(1000);
    expect(hasChanges(original, draft)).toBe(true);
    expect(original.attachments.cacheTtlMs).toBe(5000);
  });

  it('does not merge draft fields across profile boundaries', () => {
    const next = { ...saved, profile: 'backend', agentKind: 'codex' as const };
    expect(syncRuntime({ ...saved, model: 'custom' }, next)).toBe(next);
  });

  it('tracks dirty tabs, change counts, and restart requirements accurately', () => {
    expect(dirtySummary(saved, saved)).toEqual({ tabs: [], count: 0, needsRestart: false });

    const generalDraft: ConfigView = {
      ...saved,
      mode: 'team',
      model: 'custom',
      permissions: { defaultAccess: 'full', maxAccess: 'full', agy: { permissionMode: 'default' } },
    };
    expect(dirtySummary(saved, generalDraft)).toEqual({
      tabs: ['general'],
      count: 5,
      needsRestart: true,
    });
    expect(requiresRestart(saved, generalDraft)).toBe(true);

    const meetingDraft: ConfigView = {
      ...saved,
      meeting: { ...saved.meeting, enabled: true, trigger: 'hi' },
    };
    expect(dirtySummary(saved, meetingDraft)).toEqual({
      tabs: ['meeting'],
      count: 2,
      needsRestart: true,
    });

    const pollDraft: ConfigView = {
      ...saved,
      meeting: { ...saved.meeting, pollIntervalMs: 8000 },
    };
    expect(dirtySummary(saved, pollDraft)).toEqual({
      tabs: ['advanced'],
      count: 1,
      needsRestart: true,
    });

    const multiTabDraft: ConfigView = {
      ...saved,
      showToolCalls: true,
      meeting: { ...saved.meeting, autoJoinOnInvite: true, pollIntervalMs: 8000 },
      agentStopGraceMs: 2500,
    };
    expect(dirtySummary(saved, multiTabDraft)).toEqual({
      tabs: ['general', 'meeting', 'advanced'],
      count: 4,
      needsRestart: true,
    });

    const accessOnlyChange: ConfigView = {
      ...saved,
      live: true,
      access: { ...saved.access, allowedUsers: ['ou_1'] },
    };
    expect(dirtySummary(saved, accessOnlyChange)).toEqual({
      tabs: [],
      count: 0,
      needsRestart: false,
    });
  });
});
