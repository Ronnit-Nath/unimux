/**
 * C1: entry point of the detached background host (`unimux-host`). Started by the app as
 *   <electron.exe> dist-electron/electron/host/hostMain.js --user-data <folder>
 * with ELECTRON_RUN_AS_NODE=1 (plain Node works too). Exits on its own when another host
 * already serves that folder, and after a client asks it to stop (host.shutdown).
 */
import path from 'node:path';
import { createFileLog } from '../main/fileLog';
import { hostBuild } from '../main/hostBuild';
import { refreshPathFromRegistry } from '../main/registryPath';
import { HostCore } from './hostCore';
import { HostAlreadyRunningError } from './hostLock';

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const userDataDir = argValue('--user-data');
if (!userDataDir) {
  process.stderr.write('usage: hostMain.js --user-data <folder>\n');
  process.exit(2);
}

// Programs started from panes must not run in Node mode (buildPtyEnv strips it as well).
delete process.env.ELECTRON_RUN_AS_NODE;
// The PATH we were started with may be stale or broken (registryPath.ts); git, gh and the
// metadata poll need the real one. PtyManager.spawn refreshes it again for each new shell.
refreshPathFromRegistry();

const log = createFileLog(userDataDir, 'host.log');

// The host keeps agents alive: an unexpected error is logged, not allowed to kill every pane.
process.on('uncaughtException', (err) => log(`uncaught exception: ${err?.stack ?? String(err)}`));
process.on('unhandledRejection', (reason) => log(`unhandled rejection: ${(reason as Error)?.stack ?? String(reason)}`));

const projectRoot = path.resolve(__dirname, '..', '..', '..');
// Every module is loaded by now (static imports): the build the window compares on attach.
const build = hostBuild(path.join(projectRoot, 'dist-electron'), Object.keys(require.cache));
const core = new HostCore({ userDataDir, projectRoot, log, build });
core.on('stopped', () => process.exit(0));
process.on('SIGTERM', () => void core.shutdown());

core.start().catch((err: unknown) => {
  if (err instanceof HostAlreadyRunningError) {
    log('another host already serves this folder; exiting');
    process.exit(0);
  }
  log(`start failed: ${(err as Error)?.stack ?? String(err)}`);
  process.exit(1);
});
