import { describe, expect, it } from 'vitest';

import { buildPlist } from '@/daemon/launchd';
import {
  daemonStderrPath,
  daemonStdoutPath,
  launchAgentLabel,
  SERVICE_ID_ENV,
  serviceProfileId,
  systemdUnitName,
  windowsTaskName,
} from '@/daemon/paths';
import { buildLauncherCmd } from '@/daemon/schtasks';
import { buildUnit } from '@/daemon/systemd';

describe('profile-scoped daemon paths and arguments', () => {
  it('sanitizes service ids and gives each profile distinct service names and logs', () => {
    // ASCII-safe names pass through unchanged (stable existing labels).
    expect(serviceProfileId('codex_dev')).toBe('codex_dev');
    expect(serviceProfileId('codex-dev')).toBe('codex-dev');
    // Non-ASCII / label-unsafe names get a deterministic ASCII-safe id.
    expect(serviceProfileId('codex dev')).toMatch(/^codex-dev-[0-9a-f]{8}$/);
    expect(serviceProfileId('助手')).toMatch(/^profile-[0-9a-f]{8}$/);
    expect(serviceProfileId('助手')).toBe(serviceProfileId('助手'));
    expect(() => serviceProfileId('.')).toThrow(/invalid profile name/i);
    expect(launchAgentLabel('codex-dev')).toContain('codex-dev');
    expect(systemdUnitName('claude')).not.toBe(systemdUnitName('codex-dev'));
    expect(windowsTaskName('claude')).not.toBe(windowsTaskName('codex-dev'));
    expect(daemonStdoutPath('claude')).not.toBe(daemonStdoutPath('codex-dev'));
    expect(daemonStderrPath('codex-dev').replace(/\\/g, '/')).toContain(
      '/profiles/codex-dev/logs/daemon/',
    );
  });

  it('classic service pins `run --profile <profile>` and LARK_CHANNEL_HOME', () => {
    const inputs = {
      nodePath: '/usr/local/bin/node',
      bridgeEntryPath: '/repo/bin/lark-channel-bridge.mjs',
      envPath: '/usr/local/bin:/usr/bin',
      profile: 'codex-dev',
      runArgs: ['run', '--profile', 'codex-dev'],
      channelHome: '/tmp/lark-channel-home',
    };

    // Classic per-profile service pins --profile so the daemon always runs THIS
    // profile regardless of active-profile changes.
    expect(buildPlist(inputs)).toContain('<string>run</string>');
    expect(buildPlist(inputs)).toContain('<string>--profile</string>');
    expect(buildPlist(inputs)).toContain('<string>codex-dev</string>');
    expect(buildPlist(inputs)).toContain('<key>LARK_CHANNEL_HOME</key>\n        <string>/tmp/lark-channel-home</string>');
    expect(buildUnit(inputs)).toContain('run --profile codex-dev');
    expect(buildUnit(inputs)).toContain('Environment="LARK_CHANNEL_HOME=/tmp/lark-channel-home"');
    expect(buildLauncherCmd(inputs)).toContain('run --profile codex-dev');
    expect(buildLauncherCmd(inputs)).toContain('set "LARK_CHANNEL_HOME=/tmp/lark-channel-home"');
  });

  it('marks the service process and quotes profile arguments containing shell characters', () => {
    const inputs = {
      nodePath: '/usr/local/bin/node',
      bridgeEntryPath: '/repo/bin/lark-channel-bridge.mjs',
      envPath: '/usr/local/bin:/usr/bin',
      profile: 'bot&%PATH%',
      runArgs: ['run', '--profile', 'bot&%PATH%'],
      channelHome: '/tmp/lark-channel-home',
    };
    const serviceId = serviceProfileId(inputs.profile);

    expect(buildPlist(inputs)).toContain('<string>bot&amp;%PATH%</string>');
    expect(buildPlist(inputs)).toContain(`<key>${SERVICE_ID_ENV}</key>\n        <string>${serviceId}</string>`);
    expect(buildUnit(inputs)).toContain('run --profile "bot&%%PATH%%"');
    expect(buildUnit(inputs)).toContain(`Environment="${SERVICE_ID_ENV}=${serviceId}"`);
    expect(buildLauncherCmd(inputs)).toContain('run --profile "bot&%%PATH%%"');
    expect(buildLauncherCmd(inputs)).toContain(`set "${SERVICE_ID_ENV}=${serviceId}"`);
  });
});
