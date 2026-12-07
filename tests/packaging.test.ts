import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { appIconPath, appIdentity, cliScriptPath, isInstalledBuild, resourceDirs, unpackedPath } from '../electron/main/appPaths';
import { entryMode, UNINSTALL_SWITCH } from '../electron/main/entryMode';
import { geminiCommand, hasGeminiHooks, installClaudeHooks, installGeminiHooks } from '../electron/main/agentHooks';
import { hooksPointInto } from '../electron/main/uninstallCleanup';
import { explorerMenuCommands, parseRegDefaultValue } from '../electron/main/explorerMenu';
import { AppUpdater, updateDialogModel, updateErrorLine, type UpdaterBackend } from '../electron/main/updater';

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const tmpDirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'unimux-g1-'));
  tmpDirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

const INSTALL = 'C:\\Users\\A B\\AppData\\Local\\Programs\\Unimux';
const ASAR = `${INSTALL}\\resources\\app.asar`;

describe('G1: dev and installed builds stay apart', () => {
  it('gives a dev run its own user data folder, taskbar id and Explorer key', () => {
    const dev = appIdentity(false);
    const installed = appIdentity(true);
    expect(installed).toMatchObject({ dev: false, userDataName: 'Unimux', appUserModelId: pkg.build.appId, explorerKey: 'Unimux' });
    expect(dev.dev).toBe(true);
    for (const k of ['userDataName', 'appUserModelId', 'explorerKey', 'explorerLabel'] as const) {
      expect(dev[k]).not.toBe(installed[k]);
    }
    // Windows compares folder names case-insensitively.
    expect(dev.userDataName.toLowerCase()).not.toBe(installed.userDataName.toLowerCase());
  });

  it('writes the Explorer entry under the key and label it is given', () => {
    const cmds = explorerMenuCommands('add', { exe: 'C:\\e\\electron.exe', appArgs: [], key: 'UnimuxDev', label: 'Open in Unimux (dev)' }, 'HKCU\\T');
    expect(cmds[0]).toEqual(['add', 'HKCU\\T\\Directory\\shell\\UnimuxDev', '/ve', '/d', 'Open in Unimux (dev)', '/f']);
    expect(cmds.every((c) => c[1].includes('\\UnimuxDev'))).toBe(true);
    expect(explorerMenuCommands('remove', { exe: 'x', appArgs: [], key: 'UnimuxDev' }, 'HKCU\\T')).toEqual([
      ['delete', 'HKCU\\T\\Directory\\shell\\UnimuxDev', '/f'],
      ['delete', 'HKCU\\T\\Directory\\Background\\shell\\UnimuxDev', '/f'],
    ]);
  });

  it('reads a registry default value', () => {
    const out = '\r\nHKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\Unimux\\command\r\n    (Default)    REG_SZ    "C:\\A B\\Unimux.exe" --open-folder="%V"\r\n\r\n';
    expect(parseRegDefaultValue(out)).toBe('"C:\\A B\\Unimux.exe" --open-folder="%V"');
    expect(parseRegDefaultValue('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
  });
});

describe('G1: packaged paths', () => {
  it('maps paths inside app.asar to app.asar.unpacked, and leaves others alone', () => {
    expect(unpackedPath(ASAR)).toBe(`${INSTALL}\\resources\\app.asar.unpacked`);
    expect(unpackedPath(`${ASAR}\\bin\\unimux.js`)).toBe(`${INSTALL}\\resources\\app.asar.unpacked\\bin\\unimux.js`);
    expect(unpackedPath('/opt/unimux/resources/app.asar/bin')).toBe('/opt/unimux/resources/app.asar.unpacked/bin');
    expect(unpackedPath('D:\\src\\unimux')).toBe('D:\\src\\unimux');
    expect(unpackedPath('D:\\src\\app.asarx\\bin')).toBe('D:\\src\\app.asarx\\bin');
    expect(unpackedPath(`${INSTALL}\\resources\\app.asar.unpacked\\bin`)).toBe(`${INSTALL}\\resources\\app.asar.unpacked\\bin`);
  });

  it('puts bin/ and shell-integration/ on disk in a packaged build', () => {
    expect(resourceDirs(ASAR)).toEqual({
      binDir: path.join(`${INSTALL}\\resources\\app.asar.unpacked`, 'bin'),
      shellIntegrationDir: path.join(`${INSTALL}\\resources\\app.asar.unpacked`, 'shell-integration'),
    });
    expect(resourceDirs(root).binDir).toBe(path.join(root, 'bin'));
    expect(cliScriptPath(ASAR)).toBe(path.join(`${INSTALL}\\resources\\app.asar.unpacked`, 'bin', 'unimux.js'));
  });

  it('finds the icon in build/ (dev) or resources/ (packaged)', () => {
    expect(appIconPath({ isPackaged: false, projectRoot: root, resourcesPath: 'x' })).toBe(path.join(root, 'build', 'icon.ico'));
    expect(appIconPath({ isPackaged: true, projectRoot: ASAR, resourcesPath: `${INSTALL}\\resources` }, 'png')).toBe(
      path.join(`${INSTALL}\\resources`, 'icon.png'),
    );
  });

  it('updates only an installed build (uninstaller next to the exe), never a dev run or a portable zip', () => {
    const exe = `${INSTALL}\\Unimux.exe`;
    const uninstaller = path.join(path.dirname(exe), 'Uninstall Unimux.exe');
    expect(isInstalledBuild({ isPackaged: true, execPath: exe, exists: (p) => p === uninstaller })).toBe(true);
    expect(isInstalledBuild({ isPackaged: true, execPath: exe, exists: () => false })).toBe(false);
    expect(isInstalledBuild({ isPackaged: false, execPath: exe, exists: () => true })).toBe(false);
  });
});

describe('G1: what Unimux.exe was started for', () => {
  const script = cliScriptPath(ASAR);

  it('runs a hook only for our own CLI script', () => {
    expect(entryMode([`${INSTALL}\\Unimux.exe`, script, 'hook', 'claude', 'stop'], script)).toBe('hook');
    expect(entryMode([`${INSTALL}\\Unimux.exe`, script.toUpperCase(), 'hook', 'codex', '{}'], script)).toBe('hook');
    expect(entryMode([`${INSTALL}\\Unimux.exe`, 'C:\\evil\\unimux.js', 'hook', 'claude', 'stop'], script)).toBe('app');
    expect(entryMode([`${INSTALL}\\Unimux.exe`, script, 'list'], script)).toBe('app');
  });

  it('starts the app otherwise, and the uninstall cleanup on its switch', () => {
    expect(entryMode([`${INSTALL}\\Unimux.exe`], script)).toBe('app');
    expect(entryMode(['D:\\src\\node_modules\\electron\\dist\\electron.exe', '.'], script)).toBe('app');
    expect(entryMode([`${INSTALL}\\Unimux.exe`, '--open-folder=C:\\x'], script)).toBe('app');
    expect(entryMode([`${INSTALL}\\Unimux.exe`, UNINSTALL_SWITCH], script)).toBe('uninstall');
  });
});

describe('G1: agent hooks in a packaged build', () => {
  const cli = { node: `${INSTALL}\\Unimux.exe`, script: cliScriptPath(ASAR), packaged: true };

  it('runs Claude Code hooks with Unimux.exe and the unpacked CLI by absolute path', () => {
    const out = installClaudeHooks({}, cli) as { hooks: Record<string, Array<{ hooks: Array<{ command: string; args: string[] }> }>> };
    const hook = out.hooks.Stop[0].hooks[0];
    expect(hook.command).toBe(cli.node);
    expect(hook.args).toEqual([cli.script, 'hook', 'claude', 'stop']);
  });

  it('runs Gemini hooks as `unimux` from PATH (an install folder usually has a space), and still knows them', () => {
    expect(geminiCommand(cli, 'after-agent')).toBe('unimux hook gemini after-agent');
    expect(hasGeminiHooks(installGeminiHooks({}, cli))).toBe(true);
    // A dev checkout keeps node + the script path.
    expect(geminiCommand({ node: 'C:\\node\\node.exe', script: 'D:\\src\\bin\\unimux.js' }, 'x')).toBe('C:\\node\\node.exe "D:\\src\\bin\\unimux.js" hook gemini x');
  });

  it('the uninstaller removes only hooks that run this install', () => {
    const install = { execPath: cli.node, cliScript: cli.script };
    const ours = JSON.stringify(installClaudeHooks({}, cli), null, 2);
    expect(hooksPointInto('claude', ours, install)).toBe(true);
    // node.exe + this install's script (Node was on PATH when connecting)
    const viaNode = JSON.stringify(installClaudeHooks({}, { node: 'C:\\Program Files\\nodejs\\node.exe', script: cli.script }));
    expect(hooksPointInto('claude', viaNode, install)).toBe(true);
    const dev = JSON.stringify(installClaudeHooks({}, { node: 'C:\\node.exe', script: 'D:\\src\\unimux\\bin\\unimux.js' }));
    expect(hooksPointInto('claude', dev, install)).toBe(false);
    const toml = `notify = ['${cli.node}', '${cli.script}', 'hook', 'codex']  # added by Unimux: unimux hook codex\n`;
    expect(hooksPointInto('codex', toml, install)).toBe(true);
    expect(hooksPointInto('gemini', JSON.stringify(installGeminiHooks({}, cli)), install)).toBe(true);
    const devGemini = JSON.stringify(installGeminiHooks({}, { node: 'C:\\node.exe', script: 'D:\\src\\bin\\unimux.js' }));
    expect(hooksPointInto('gemini', devGemini, install)).toBe(false);
  });
});

describe('G1: updates', () => {
  function fakeBackend() {
    const listeners: Record<string, (arg: never) => void> = {};
    const backend = {
      autoDownload: false,
      autoInstallOnAppQuit: true,
      on: (event: string, l: (arg: never) => void) => {
        listeners[event] = l;
      },
      checkForUpdates: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(),
    };
    return { backend: backend as unknown as UpdaterBackend & typeof backend, emit: (e: string, arg: unknown) => listeners[e](arg as never) };
  }

  function setup(answer: boolean) {
    const { backend, emit } = fakeBackend();
    const calls: string[] = [];
    const timers: Array<() => void> = [];
    const updater = new AppUpdater({
      backend,
      log: () => undefined,
      ask: vi.fn(async (v: string) => {
        calls.push(`ask ${v}`);
        return answer;
      }),
      beforeInstall: async () => {
        calls.push('stop host');
      },
      onReady: (v) => calls.push(`tray ${v}`),
      setTimeout: (fn) => timers.push(fn),
      setInterval: (fn) => timers.push(fn),
    });
    backend.quitAndInstall.mockImplementation(() => calls.push('quitAndInstall'));
    return { backend, emit, calls, timers, updater };
  }

  it('downloads in the background but never installs on quit by itself', async () => {
    const { backend, timers, updater } = setup(false);
    expect(backend.autoDownload).toBe(true);
    expect(backend.autoInstallOnAppQuit).toBe(false);
    updater.start();
    expect(backend.checkForUpdates).not.toHaveBeenCalled();
    timers[0]();
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('asks once; "Restart and Update" stops the host first, then installs silently and restarts', async () => {
    const { emit, calls, backend, updater } = setup(true);
    emit('update-downloaded', { version: '0.9.1' });
    await vi.waitFor(() => expect(calls).toContain('quitAndInstall'));
    expect(calls).toEqual(['tray 0.9.1', 'ask 0.9.1', 'stop host', 'quitAndInstall']);
    expect(backend.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(updater.readyVersion).toBe('0.9.1');
  });

  it('"Later" keeps it for the tray, and the same version is not asked again', async () => {
    const { emit, calls, backend, updater } = setup(false);
    emit('update-downloaded', { version: '0.9.1' });
    emit('update-downloaded', { version: '0.9.1' });
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.filter((c) => c.startsWith('ask'))).toEqual(['ask 0.9.1']);
    expect(backend.quitAndInstall).not.toHaveBeenCalled();
    await updater.install();
    expect(calls.slice(-2)).toEqual(['stop host', 'quitAndInstall']);
  });

  it('logs a failed check as one short line, without the response headers', () => {
    const err = new Error(
      '404 \n"method: GET url: https://github.com/Ronnit-Nath/unimux/releases.atom\\n\\nPlease double check that your authentication token is correct."\nHeaders: {\n  "set-cookie": ["_gh_sess=secret"]\n}',
    );
    expect(updateErrorLine(err)).toBe('HTTP 404 from https://github.com/Ronnit-Nath/unimux/releases.atom');
    expect(updateErrorLine(new Error('net::ERR_INTERNET_DISCONNECTED\nmore'))).toBe('net::ERR_INTERNET_DISCONNECTED');
  });

  it('says what installing stops', () => {
    const running = updateDialogModel('0.9.1', { count: 2, keepLabel: 'k', stopLabel: 's' });
    expect(running.message).toBe('Unimux 0.9.1 is ready to install.');
    expect(running.detail).toMatch(/stops the background host: 2 still running/);
    expect(updateDialogModel('0.9.1', null).detail).not.toMatch(/still running/);
    expect(running.buttons).toEqual(['Restart and Update', 'Later']);
  });
});

describe('G1: electron-builder configuration', () => {
  const build = pkg.build;

  it('starts at entry.js and ships what the packaged app reads at runtime', () => {
    expect(pkg.main).toBe('dist-electron/electron/main/entry.js');
    expect(fs.existsSync(path.join(root, 'electron', 'main', 'entry.ts'))).toBe(true);
    for (const f of ['dist/**/*', 'dist-electron/**/*', 'bin/**/*', 'shell-integration/**/*']) expect(build.files).toContain(f);
    // Shells run the CLI and read the integration scripts; node-pty loads native code.
    for (const f of ['bin/**/*', 'shell-integration/**/*', 'node_modules/@lydell/**/*']) expect(build.asarUnpack).toContain(f);
    expect(build.extraResources).toEqual(
      expect.arrayContaining([
        { from: 'build/icon.ico', to: 'icon.ico' },
        { from: 'build/icon.png', to: 'icon.png' },
      ]),
    );
    expect(fs.existsSync(path.join(root, build.nsis.include))).toBe(true);
  });

  it('flips the Electron fuses that are safe, and keeps RunAsNode for the host and the CLI', () => {
    expect(build.electronFuses).toEqual({
      runAsNode: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      enableCookieEncryption: true,
    });
  });

  it('names the exe and uninstaller the way the CLI wrapper and the updater expect', () => {
    expect(build.productName).toBe('Unimux');
    expect(build.win.executableName).toBe('Unimux');
    expect(fs.readFileSync(path.join(root, 'bin', 'unimux.cmd'), 'utf8')).toContain('Unimux.exe');
    expect(build.nsis.oneClick).toBe(false);
    expect(build.publish[0]).toMatchObject({ provider: 'github', owner: 'Ronnit-Nath', repo: 'unimux' });
  });

  it('lists every package the main process and host import as a runtime dependency', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(path.join(root, 'electron'));
    walk(path.join(root, 'src', 'shared'));
    const used = new Set<string>();
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/(?:^import (?!type )[^;]*? from |require\()'([^'.][^']*)'/gm)) {
        const spec = m[1];
        if (spec.startsWith('node:') || spec === 'electron') continue;
        used.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
      }
    }
    expect([...used].sort()).toEqual(expect.arrayContaining(['@lydell/node-pty', '@xterm/headless']));
    for (const name of used) expect(pkg.dependencies, name).toHaveProperty(name);
    expect(pkg.dependencies).toHaveProperty('electron-updater');
    expect(pkg.dependencies).not.toHaveProperty('react');
  });

  it('uses a real multi-size icon', () => {
    const ico = fs.readFileSync(path.join(root, 'build', 'icon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1); // icon
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    expect(sizes).toEqual(expect.arrayContaining([16, 32, 256]));
    const png = fs.readFileSync(path.join(root, 'build', 'icon.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(256);
  });

  it('keeps build/ in git', () => {
    const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(ignore.some((l) => /^\/?build\/?$/.test(l.trim()))).toBe(false);
  });

  it('packs a fresh dist-electron, without the output of deleted sources', () => {
    for (const script of ['dist', 'dist:dir']) expect(pkg.scripts[script]).toMatch(/^node scripts\/clean\.mjs && npm run build && /);
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'dist-electron', 'electron'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'dist-electron', 'electron', 'gone.js'), '');
    fs.writeFileSync(path.join(dir, 'keep.txt'), '');
    execFileSync(process.execPath, [path.join(root, 'scripts', 'clean.mjs')], { cwd: dir });
    expect(fs.readdirSync(dir)).toEqual(['keep.txt']);
  });

  it('ships the licence and the notices of everything bundled or packed', () => {
    expect(build.extraFiles).toEqual([
      { from: 'LICENSE', to: 'LICENSE.txt' },
      { from: 'out/THIRD-PARTY-NOTICES.txt', to: 'THIRD-PARTY-NOTICES.txt' },
    ]);
    for (const script of ['dist', 'dist:dir']) expect(pkg.scripts[script]).toMatch(/ && node scripts\/notices\.mjs && electron-builder /);
    expect(pkg.license).toBe('GPL-3.0-or-later');
    expect(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')).toMatch(/GNU GENERAL PUBLIC LICENSE\s+Version 3/);

    const file = path.join(tmp(), 'notices.txt');
    execFileSync(process.execPath, [path.join(root, 'scripts', 'notices.mjs'), file]);
    const text = fs.readFileSync(file, 'utf8');
    const listed = [...text.matchAll(/^ {2}- (.+?) \(/gm)].map((m) => m[1].split(' ')[0]);
    const expected = [
      ...Object.keys(pkg.dependencies),
      ...['@xterm/xterm', '@xterm/addon-webgl', 'react', 'react-dom', 'scheduler', 'zustand', 'lucide-react', '@fontsource/jetbrains-mono'],
      ...['Electron', 'lazy-val', 'Elevate', 'NSIS'],
    ];
    expect(listed).toEqual(expect.arrayContaining(expected));
    for (const s of ['The xterm.js authors', 'SIL OPEN FONT LICENSE', 'Meta Platforms', 'Paul Henschel', 'LICENSES.chromium.html']) expect(text).toContain(s);
    expect(text).not.toContain('undefined');
    // Build tools and tests aren't shipped.
    for (const name of ['vite', 'typescript', 'electron-builder', 'happy-dom']) expect(listed).not.toContain(name);
  });

  it('writes SHA-256 checksums of the release files', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, `Unimux-Setup-${pkg.version}.exe`), 'installer');
    fs.writeFileSync(path.join(dir, `Unimux-${pkg.version}-win-x64.zip`), 'zip');
    fs.writeFileSync(path.join(dir, 'latest.yml'), 'x');
    fs.writeFileSync(path.join(dir, `Unimux-Setup-0.0.1.exe`), 'old');
    execFileSync(process.execPath, [path.join(root, 'scripts', 'checksums.mjs'), dir], { cwd: root });
    const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
    expect(fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8')).toBe(
      `${sha('zip')}  Unimux-${pkg.version}-win-x64.zip\n${sha('installer')}  Unimux-Setup-${pkg.version}.exe\n`,
    );
  });
});

describe.runIf(process.platform === 'win32')('G1: CLI wrapper', () => {
  /** A fake install: <dir>/Unimux.exe (node.exe linked) + resources/app.asar.unpacked/bin. */
  function fakeInstall(withExe: boolean): string {
    const dir = tmp();
    const bin = path.join(dir, 'resources', 'app.asar.unpacked', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(path.join(root, 'bin', 'unimux.cmd'), path.join(bin, 'unimux.cmd'));
    // Stands in for the CLI: reports which program ran it and how.
    fs.writeFileSync(
      path.join(bin, 'unimux.js'),
      'console.log(JSON.stringify({ exe: require("path").basename(process.execPath), runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, args: process.argv.slice(2) }))',
    );
    if (withExe) {
      try {
        fs.linkSync(process.execPath, path.join(dir, 'Unimux.exe'));
      } catch {
        fs.copyFileSync(process.execPath, path.join(dir, 'Unimux.exe'));
      }
    }
    return bin;
  }

  const run = (bin: string, ...args: string[]) => {
    const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${path.join(bin, 'unimux.cmd')} ${args.join(' ')} & call echo after=%ELECTRON_RUN_AS_NODE%"`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: 'outer' },
    });
    const [json, after] = r.stdout.trim().split(/\r?\n/);
    return { out: JSON.parse(json), after: after.trim() };
  };

  it('runs the CLI with the bundled Unimux.exe in Node mode, and the variable does not leak', () => {
    const { out, after } = run(fakeInstall(true), 'notify', '"done (ok)"', 'x)y');
    expect(out).toEqual({ exe: 'Unimux.exe', runAsNode: '1', args: ['notify', 'done (ok)', 'x)y'] });
    expect(after).toBe('after=outer'); // setlocal: the caller's value is back
  });

  it('falls back to node in a dev checkout', () => {
    const { out } = run(fakeInstall(false), 'list');
    expect(out.exe.toLowerCase()).toBe('node.exe');
    expect(out.runAsNode).toBe('outer'); // untouched
  });
});

describe('G1: the CLI talks to its own app outside Unimux', () => {
  const missing = (cliPath: string) => {
    const appData = tmp();
    const env: NodeJS.ProcessEnv = { ...process.env, APPDATA: appData, XDG_CONFIG_HOME: appData };
    for (const k of ['UNIMUX_SOCKET', 'UNIMUX_TOKEN', 'UNIMUX_CONTROL_FILE']) delete env[k];
    const r = spawnSync(process.execPath, [cliPath, 'list'], { encoding: 'utf8', env });
    return r.stderr;
  };

  it('a dev checkout reads Unimux-dev/control.json', () => {
    expect(missing(path.join(root, 'bin', 'unimux.js'))).toMatch(/[\\/]Unimux-dev[\\/]control\.json/);
  });

  it('an installed copy reads Unimux/control.json', () => {
    const bin = path.join(tmp(), 'resources', 'app.asar.unpacked', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(path.join(root, 'bin', 'unimux.js'), path.join(bin, 'unimux.js'));
    expect(missing(path.join(bin, 'unimux.js'))).toMatch(/[\\/]Unimux[\\/]control\.json/);
  });
});

describe.runIf(process.platform === 'win32')('G1: uninstall cleanup', () => {
  const REG_ROOT = 'HKCU\\Software\\UnimuxG1UnitTest';

  afterAll(() => {
    spawnSync('reg.exe', ['delete', REG_ROOT, '/f'], { windowsHide: true });
  });

  it('removes this install\'s hooks and Explorer entry, and keeps everything else', async () => {
    const { runUninstallCleanup } = await import('../electron/main/uninstallCleanup');
    const { applyExplorerMenu, readExplorerMenuCommand } = await import('../electron/main/explorerMenu');
    const home = tmp();
    const install = path.join(home, 'Programs', 'Unimux');
    const execPath = path.join(install, 'Unimux.exe');
    const cliScript = path.join(install, 'resources', 'app.asar.unpacked', 'bin', 'unimux.js');
    const env = { ...process.env, UNIMUX_EXPLORER_REG_ROOT: REG_ROOT, CODEX_HOME: '', COPILOT_HOME: '' };
    const saved = process.env.UNIMUX_EXPLORER_REG_ROOT;
    process.env.UNIMUX_EXPLORER_REG_ROOT = REG_ROOT;
    try {
      // Claude settings with a BOM (PowerShell 5 writes one), our hooks and one of the user's.
      const settings = installClaudeHooks({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, { node: execPath, script: cliScript });
      fs.mkdirSync(path.join(home, '.claude'));
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), `\uFEFF${JSON.stringify(settings, null, 2)}`);
      await applyExplorerMenu(true, { exe: execPath, appArgs: [], key: 'Unimux' }, REG_ROOT);
      await applyExplorerMenu(true, { exe: 'C:\\other\\Unimux.exe', appArgs: [], key: 'UnimuxDev' }, REG_ROOT);

      const done = await runUninstallCleanup({ home, execPath, cliScript, env });
      expect(done).toEqual(['hooks:claude', 'explorer-menu']);
      expect(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'))).toEqual({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
      });
      expect(await readExplorerMenuCommand('Unimux', REG_ROOT)).toBeNull();
      // Another copy's entry stays.
      expect(await readExplorerMenuCommand('UnimuxDev', REG_ROOT)).toContain('C:\\other\\Unimux.exe');
      // Nothing of ours left: a second run does nothing.
      expect(await runUninstallCleanup({ home, execPath, cliScript, env })).toEqual([]);
    } finally {
      if (saved === undefined) delete process.env.UNIMUX_EXPLORER_REG_ROOT;
      else process.env.UNIMUX_EXPLORER_REG_ROOT = saved;
    }
  });
});
