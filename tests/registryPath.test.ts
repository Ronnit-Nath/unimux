import { describe, expect, it } from 'vitest';
import {
  expandEnvRefs,
  mergePathEntries,
  parseRegPathValue,
  refreshPathFromRegistry,
  registryPathEntries,
} from '../electron/main/registryPath';

describe('registry PATH', () => {
  it('parses the Path value from reg query output, REG_SZ or REG_EXPAND_SZ', () => {
    const user = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_SZ    C:\\Users\\A B\\AppData\\Roaming\\npm;C:\\tools\r\n\r\n';
    expect(parseRegPathValue(user)).toBe('C:\\Users\\A B\\AppData\\Roaming\\npm;C:\\tools');
    const machine = 'HKEY_LOCAL_MACHINE\\...\\Environment\r\n    Path    REG_EXPAND_SZ    %SystemRoot%\\system32;C:\\Program Files\\Git\\cmd\r\n';
    expect(parseRegPathValue(machine)).toBe('%SystemRoot%\\system32;C:\\Program Files\\Git\\cmd');
    expect(parseRegPathValue('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
  });

  it('expands %VAR% references case-insensitively and keeps unknown ones', () => {
    const env = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\a' };
    expect(expandEnvRefs('%SYSTEMROOT%\\system32;%UserProfile%\\bin;%NOPE%\\x', env)).toBe(
      'C:\\Windows\\system32;C:\\Users\\a\\bin;%NOPE%\\x',
    );
  });

  it('appends only missing entries and keeps the current ones first, in order', () => {
    // The stub PATH an installer-restarted Explorer passed on (the reported bug).
    const stub = '"C:\\Users\\a\\AppData\\Local\\Programs\\Opera";C:\\WINDOWS\\system32;C:\\Program Files\\Bitdefender';
    const merged = mergePathEntries(stub, [
      'C:\\Windows\\System32\\', // same folder: case and trailing slash differ
      'C:\\Program Files\\Git\\cmd',
      'C:\\Users\\a\\AppData\\Roaming\\npm',
      'C:\\Program Files\\Git\\cmd',
    ]);
    expect(merged).toBe(`${stub};C:\\Program Files\\Git\\cmd;C:\\Users\\a\\AppData\\Roaming\\npm`);
    expect(mergePathEntries('C:\\a;;C:\\b', [])).toBe('C:\\a;C:\\b');
    expect(mergePathEntries('', ['C:\\a'])).toBe('C:\\a');
  });

  it('does nothing off Windows', () => {
    const env = { PATH: '/usr/bin' };
    expect(refreshPathFromRegistry(env, 'linux')).toBe(false);
    expect(env.PATH).toBe('/usr/bin');
  });

  it.runIf(process.platform === 'win32')('restores the registry entries to a stub PATH (live registry)', () => {
    const entries = registryPathEntries(process.env, 0);
    expect(entries.length).toBeGreaterThan(0);
    const env: Record<string, string | undefined> = { ...process.env, Path: 'C:\\stub-only' };
    for (const k of Object.keys(env)) if (k !== 'Path' && k.toUpperCase() === 'PATH') delete env[k];
    expect(refreshPathFromRegistry(env, 'win32')).toBe(true);
    const parts = env.Path!.split(';');
    expect(parts[0]).toBe('C:\\stub-only');
    expect(parts.map((p) => p.toLowerCase())).toContain(`${process.env.SystemRoot}\\system32`.toLowerCase());
    expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).toEqual(['Path']);
    // Already complete: no change.
    expect(refreshPathFromRegistry(env, 'win32')).toBe(false);
  });
});
