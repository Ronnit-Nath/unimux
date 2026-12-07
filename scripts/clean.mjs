// Removes dist-electron/ before a packaged build: tsc never deletes the output of a source file
// that is gone, and electron-builder packs everything in there. (Vite empties dist/ itself.)
import fs from 'node:fs';

fs.rmSync('dist-electron', { recursive: true, force: true });
