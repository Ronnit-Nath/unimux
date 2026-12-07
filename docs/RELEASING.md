# Releasing

How a version of Unimux is built and published. Nothing is published automatically: `npm run dist` only builds, and the release is uploaded by hand.

## 1. Prepare

1. Set `version` in `package.json` and run `npm install --package-lock-only`.
2. Add a section for the version to `CHANGELOG.md`.
3. Update the file names in the README's Install section.
4. Run `npm run typecheck` and `npm test`.
5. Commit and push to `main`.

## 2. Build

```powershell
npm run dist
```

This writes the five release files to `release\`:

| File | Purpose |
| --- | --- |
| `Unimux-Setup-<version>.exe` | The installer |
| `Unimux-Setup-<version>.exe.blockmap` | Lets the updater download only what changed |
| `latest.yml` | Tells installed copies which version is newest, with its SHA-512 |
| `Unimux-<version>-win-x64.zip` | The portable version |
| `SHA256SUMS.txt` | Checksums of the installer and the zip |

Always upload the five files from one build. The hashes in `latest.yml` and `SHA256SUMS.txt` won't match files from another build.

Test the app from `release\win-unpacked`. Be careful with the installer: it can close every running `Unimux.exe`, along with its agents.

## 3. Tag

Tag the commit the files were built from, or a later one that changes only documentation or metadata:

```powershell
git tag -a v<version> -m "Unimux <version>"
git push origin v<version>
```

## 4. Publish

1. On GitHub, open **Releases → Draft a new release** and choose the tag.
2. Title it `Unimux <version>` and paste the version's section from `CHANGELOG.md`.
3. Attach the five files.
4. Leave **Set as a pre-release** off and **Set as the latest release** on. The updater only sees the latest normal release.
5. Publish.

The repository must be public, or downloads and updates won't work.

## 5. Check

1. In a private browser window, open the [latest release](https://github.com/Ronnit-Nath/unimux/releases/latest) and download the installer and `SHA256SUMS.txt`.
2. Run the checksum check from the [README](../README.md#install). It must print `True`.
3. Open [`latest.yml`](https://github.com/Ronnit-Nath/unimux/releases/latest/download/latest.yml) and check that it names the new version.

Don't replace the files of a published release, because installed copies may already have it. Publish a new version instead.
