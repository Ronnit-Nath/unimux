/**
 * G1: package.json's `main`. Starts the app, or answers an agent hook / the uninstaller without
 * opening a window (see entryMode.ts). Kept free of side effects until the mode is known.
 */
import os from 'node:os';
import path from 'node:path';
import { cliScriptPath } from './appPaths';
import { entryMode } from './entryMode';

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const cliScript = cliScriptPath(projectRoot);
const mode = entryMode(process.argv, cliScript);

if (mode === 'hook') {
  // The CLI reads process.argv.slice(2) (hook <agent> <event>) and calls process.exit itself.
  require(cliScript);
} else if (mode === 'uninstall') {
  import('./uninstallCleanup')
    .then(({ runUninstallCleanup }) =>
      runUninstallCleanup({ home: os.homedir(), execPath: process.execPath, cliScript, env: process.env }),
    )
    .catch(() => undefined)
    .finally(() => process.exit(0));
} else {
  require('./index');
}
