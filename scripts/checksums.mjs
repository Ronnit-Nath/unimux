// G1: SHA-256 checksums of the release files, written to release/SHA256SUMS.txt in the
// `sha256sum` format (verify on Windows with `certutil -hashfile <file> SHA256` or
// `Get-FileHash <file>`). Run by `npm run dist` after electron-builder.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'release');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const files = fs
  .readdirSync(dir)
  .filter((f) => f.includes(version) && /\.(exe|zip)$/i.test(f))
  .sort();
if (files.length === 0) {
  console.error(`No release files for ${version} in ${dir}`);
  process.exit(1);
}
const lines = files.map((f) => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
  return `${hash}  ${f}`;
});
fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
