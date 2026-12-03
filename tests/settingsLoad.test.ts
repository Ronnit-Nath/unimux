import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionStore } from '../electron/main/sessionStore';
import { DEFAULT_SETTINGS } from '../src/shared/themes';

/** settings.json can be edited by hand or damaged: every setting must load with its own type. */
function load(raw: Record<string, unknown>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-settings-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(raw));
  return new SessionStore(dir).loadSettings();
}

describe('settings.json on load', () => {
  it('a value of the wrong type falls back to the default', () => {
    const s = load({ restoreScrollback: 'false', doNotDisturb: 1, themeId: 42, cursorStyle: 'zigzag', fontSize: '20' });
    expect(s.restoreScrollback).toBe(DEFAULT_SETTINGS.restoreScrollback);
    expect(s.doNotDisturb).toBe(DEFAULT_SETTINGS.doNotDisturb);
    expect(s.themeId).toBe(DEFAULT_SETTINGS.themeId);
    expect(s.cursorStyle).toBe(DEFAULT_SETTINGS.cursorStyle);
    expect(s.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
  });

  it('valid values are kept, numbers clamped and unknown keys dropped', () => {
    const s = load({ restoreScrollback: false, themeId: 'nord', fontSize: 99, agentProcessNames: ['Claude.exe'], bogus: true });
    expect(s.restoreScrollback).toBe(false);
    expect(s.themeId).toBe('nord');
    expect(s.fontSize).toBe(28);
    // E0: the old agentProcessNames list is migrated into the agent list.
    expect(s.agents.map((a) => a.id)).toContain('claude');
    expect('agentProcessNames' in s).toBe(false);
    expect('bogus' in s).toBe(false);
  });
});
