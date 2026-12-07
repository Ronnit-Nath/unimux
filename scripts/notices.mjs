// G1: writes the licence texts of everything Unimux ships besides its own code to
// out/THIRD-PARTY-NOTICES.txt; electron-builder puts it next to Unimux.exe (`extraFiles`), in the
// installer and the zip. Run by `npm run dist` and `dist:dir`. A package whose licence text can't
// be found fails the build: add it to LICENSE_FROM or MIT_WITHOUT_FILE after checking it.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outFile = path.resolve(process.argv[2] ?? path.join(root, 'out', 'THIRD-PARTY-NOTICES.txt'));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Packages published without a licence file: the same project's licence, from another package. */
const LICENSE_FROM = {
  '@xterm/headless': '@xterm/xterm',
  '@xterm/addon-serialize': '@xterm/xterm',
  '@lydell/node-pty-win32-x64': '@lydell/node-pty',
};
/** Packages that declare MIT but publish no licence text anywhere: their copyright holder. */
const MIT_WITHOUT_FILE = { 'lazy-val': 'Vladimir Krivosheev' };

const mit = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const NSIS = `Copyright (C) 1999-2018 Contributors

This software is provided 'as-is', without any express or implied warranty. In
no event will the authors be held liable for any damages arising from the use of
this software.

Permission is granted to anyone to use this software for any purpose, including
commercial applications, and to alter it and redistribute it freely, subject to
the following restrictions:

  1. The origin of this software must not be misrepresented; you must not claim
     that you wrote the original software. If you use this software in a product,
     an acknowledgment in the product documentation would be appreciated but is
     not required.
  2. Altered source versions must be plainly marked as such, and must not be
     misrepresented as being the original software.
  3. This notice may not be removed or altered from any source distribution.`;

/** Packages the interface imports; Vite bundles them into dist/. */
function rendererPackages() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|css)$/.test(p)) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/(?:^import|\bfrom|\bimport\()\s*['"](@?[a-z][\w.-]*(?:\/[^'"\s]+)?)['"]/gm)) {
          if (/^(@shared|@renderer)\//.test(m[1])) continue;
          names.add(m[1].split('/').slice(0, m[1].startsWith('@') ? 2 : 1).join('/'));
        }
      }
    }
  };
  walk(path.join(root, 'src'));
  return [...names];
}

/** node_modules/<name> as `from` would resolve it. */
function packageDir(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const p = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(p, 'package.json'))) return p;
    if (path.dirname(dir) === dir) return null;
  }
}

function licenseText(name, dir) {
  const file = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  if (file) return fs.readFileSync(path.join(dir, file), 'utf8');
  if (LICENSE_FROM[name]) return licenseText(LICENSE_FROM[name], packageDir(LICENSE_FROM[name], root));
  if (MIT_WITHOUT_FILE[name]) return mit(MIT_WITHOUT_FILE[name]);
  throw new Error(`No licence text for ${name} (${dir})`);
}

const packages = new Map();
function add(name, from, optional = false) {
  const dir = packageDir(name, from);
  if (!dir) {
    if (optional) return; // another platform's prebuilt binary
    throw new Error(`${name} isn't installed`);
  }
  const pkg = readJson(path.join(dir, 'package.json'));
  const key = `${name} ${pkg.version}`;
  if (packages.has(key)) return;
  packages.set(key, { license: pkg.license, text: licenseText(name, dir) });
  for (const dep of Object.keys(pkg.dependencies ?? {})) if (!pkg.optionalDependencies?.[dep]) add(dep, dir);
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) add(dep, dir, true);
}
for (const name of [...Object.keys(readJson(path.join(root, 'package.json')).dependencies), ...rendererPackages()]) add(name, root);

const electron = readJson(path.join(root, 'node_modules', 'electron', 'package.json')).version;
const entries = [
  {
    title: `Electron ${electron}`,
    license: 'MIT',
    text: `${fs.readFileSync(path.join(root, 'node_modules', 'electron', 'LICENSE'), 'utf8').trim()}

Electron includes Chromium, Node.js, FFmpeg (ffmpeg.dll, LGPL 2.1 or later, a
separate library that can be replaced), the DirectX Shader Compiler, SwiftShader,
the Vulkan loader and many other components. Their licences are in
LICENSES.chromium.html, next to this file. The source code of this Electron
version, and of the Chromium, Node.js and FFmpeg versions it uses, is linked from
https://github.com/electron/electron/tree/v${electron}

d3dcompiler_47.dll is the Direct3D HLSL Compiler, a Microsoft redistributable
that Electron ships. Copyright (c) Microsoft Corporation. All rights reserved. It
isn't open source.`,
  },
  ...[...packages].sort(([a], [b]) => (a < b ? -1 : 1)).map(([title, p]) => ({ title, ...p })),
  {
    title: 'Elevate (resources\\elevate.exe, installed copies only)',
    license: 'MIT',
    text: `https://github.com/jpassing/elevate\n\n${mit('2007 Johannes Passing')}`,
  },
  { title: 'NSIS (the installer and uninstaller)', license: 'zlib/libpng', text: `https://nsis.sourceforge.io\n\n${NSIS}` },
];

const line = '='.repeat(80);
const text = `Third-party notices for Unimux

Unimux itself is licensed under the GNU General Public License, version 3 or
later: see LICENSE.txt. It ships with the components below, which keep their own
licences.

${entries.map((e) => `  - ${e.title} (${e.license})`).join('\n')}

${entries.map((e) => `${line}\n${e.title}\nLicence: ${e.license}\n${line}\n\n${e.text.replace(/\r\n/g, '\n').trim()}\n`).join('\n')}`;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, text);
console.log(`${entries.length} third-party notices: ${outFile}`);
