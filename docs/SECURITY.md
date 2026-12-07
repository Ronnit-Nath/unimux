# Security

This file covers how Unimux protects itself as of A3, and where it falls short.

## Electron security checklist

Based on [Electron's security checklist](https://www.electronjs.org/docs/latest/tutorial/security#checklist-security-recommendations). Verified on 2026-12-02 against Electron 45.6.0 (Chromium 156, Node 24.23), both in unit tests and in the running app. The policy code is in `electron/main/security.ts` (unit tested in `tests/electronHardening.test.ts`). It's applied in `electron/main/index.ts`.

| # | Recommendation | Result | Notes |
| --- | --- | --- | --- |
| 1 | Only load secure content | **Pass (with exception)** | The app page is bundled locally. Browser panes may load `http://` as well as `https://`, because local dev servers (`localhost:5173`) are a core use. Every other scheme is refused. |
| 2 | No Node.js integration for remote content | **Pass** | `nodeIntegration: false` and `nodeIntegrationInSubFrames: false` on the main window. `will-attach-webview` forces both off for every webview. |
| 3 | Enable context isolation | **Pass** | `contextIsolation: true` on the main window and on every webview. |
| 4 | Enable process sandboxing | **Pass** | `sandbox: true` on the main window and on every webview. The preload only uses `contextBridge` and `ipcRenderer`, and its compiled output only `require`s `electron`, which is all a sandboxed preload may load since Electron 45 (no `Buffer`, `setImmediate`, `events`, `timers` or `url`). |
| 5 | Handle session permission requests | **Pass** | The app session allows only clipboard read/write, which terminal copy and paste need. The `persist:browser` session allows fullscreen and clipboard write. It asks for camera and microphone (`media`), location, notifications, screen capture (`display-capture`, which since Electron 45 is the only permission screen capture requests use), MIDI, clipboard read and similar, with Deny as the default button and an optional "Remember for this session". Everything else, including devices (HID, USB, serial), is denied. |
| 6 | Don't disable `webSecurity` | **Pass** | It's on everywhere and forced on for webviews. |
| 7 | Define a Content Security Policy | **Pass** | A `<meta>` CSP is injected by `cspHtmlPlugin` (`src/shared/csp.ts`). In production it's `script-src 'self'` with no `unsafe-eval`, plus `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'` and `form-action 'none'`. Styles allow `'unsafe-inline'` because React style props and xterm's injected styles need it. The dev build also allows inline scripts and the Vite HMR socket. |
| 8 | Don't enable `allowRunningInsecureContent` | **Pass** | Set to `false` explicitly and forced off for webviews. |
| 9 | Don't enable experimental features | **Pass** | Set to `false` explicitly and forced off for webviews. |
| 10 | Don't use `enableBlinkFeatures` | **Pass** | Not used. |
| 11 | `<webview>`: don't use `allowpopups` | **Fail (mitigated)** | `allowpopups` stays on, because without it a link with `target=_blank` does nothing. No popup ever opens: every webContents has a window-open handler that denies the window and passes only http(s) URLs to the system browser. |
| 12 | `<webview>`: verify options and params | **Pass** | `will-attach-webview` runs `hardenWebviewAttach`: it removes `preload`/`preloadURL`, forces isolation, the sandbox and `webviewTag: false`, requires the `persist:browser` partition and an http(s) or `about:blank` `src`, and otherwise refuses the attach. |
| 13 | Disable or limit navigation | **Pass** | The app window blocks every `will-navigate`. Webviews block `will-navigate` and `will-redirect` to non-web URLs and stop main-frame navigations (including `loadURL` from the embedder) to them. `file:` is intercepted in the browser session and returns 403. The address bar, IPC and CLI also refuse non-web URLs. |
| 14 | Disable or limit new windows | **Pass** | `setWindowOpenHandler` on every webContents returns `deny`. |
| 15 | Don't use `shell.openExternal` with untrusted content | **Pass** | Only URLs that parse as `http:` or `https:` are opened (`isSafeExternalUrl`), so `file:`, `ms-settings:`, UNC paths and the like are refused. |
| 16 | Use a current version of Electron | **Pass** | Electron 45.6.0, the latest stable release on 2026-12-02. |
| 17 | Validate the sender of all IPC messages | **Pass** | Every `ipcMain` handler goes through `ipcHandle`/`ipcOn`. These accept only the main frame of the main window showing the app page (`isTrustedIpcSender`), and check the arguments against `IPC_SCHEMAS` (types, enums, sizes, URL policy). Settings and surface patches are also filtered by `sanitizeSettingsPatch` and `sanitizeRendererSurfacePatch`. |
| 18 | Prefer custom protocols over `file://` | **Fail** | The app page loads from `file://.../dist/index.html`. This is mitigated because the page can't navigate, IPC accepts only that exact file, the renderer is sandboxed with a strict CSP, and browser panes can't load `file:`. Switching to a privileged `app://` scheme is still open (not part of G1 / v0.9.0). |
| 19 | Check which fuses you can change | **Pass (G1)** | Packaged builds (`build.electronFuses` in `package.json`): `NODE_OPTIONS` and `--inspect` arguments are ignored, the asar archive's integrity is checked, the app loads only from the asar, and cookies are encrypted. `RunAsNode` stays enabled, because the background host and the CLI wrappers run the bundled binary with `ELECTRON_RUN_AS_NODE`. `GrantFileProtocolExtraPrivileges` stays on while the page loads from `file://` (#18). |
| 20 | Don't expose Electron APIs to untrusted web content | **Pass** | The preload exposes only the typed `window.unimux` API (`UnimuxApi`), never `ipcRenderer` itself. Webviews get no preload. |

## Other protections

- **Packaged builds ignore `VITE_DEV_SERVER_URL`** (`resolveRendererTarget`). Unpackaged builds accept it only for `http://localhost` or `http://127.0.0.1`.
- **`browser eval` is off by default.** The first `unimux browser eval` shows a dialog with the script and three buttons: Deny (the default), Run Once, and Allow for This Session. Other browser commands don't ask. Every browser command also needs the pane's control grant (A2).
- **Webview DevTools** can be opened only for webview webContents, never the app window.
- **Control pipe** (A2): random pipe name, tokens, per-pane permissions, size and rate limits. See `docs/PROTOCOL.md`.
- **Background host** (C1): the host serves the same pipe with the same tokens. Its host-only commands (`subscribe`, `app.*`, `host.*`) need the app credential; panes get `forbidden`. `app.call` checks its arguments against the same `IPC_SCHEMAS` as the renderer's IPC. On Windows the app starts the host through PowerShell `Start-Process` (ShellExecute), so the host inherits none of the app's handles (sockets, pipes, files). Panes never inherit `ELECTRON_RUN_AS_NODE`.

## Installer and updates (G1)

- **The builds are not code-signed.** Windows SmartScreen warns on first run ("Windows protected your PC": More info, then Run anyway). Check the download against `SHA256SUMS.txt` from the release (`Get-FileHash .\Unimux-Setup-0.9.0.exe`).
- **Updates** come from the project's GitHub Releases over HTTPS (electron-updater), for installed builds only (not the portable zip). The downloaded installer is checked against the SHA-512 in `latest.yml`. Without a signature there is no publisher check, so the trust rests on the GitHub account that publishes the release. An update is only installed after the user clicks "Restart and Update".
- **Per-user install** (`%LOCALAPPDATA%\Programs\Unimux` by default), no admin rights. The uninstaller removes the agent hooks and the Explorer entry that point at that install (`electron/main/uninstallCleanup.ts`) and keeps user data in `%APPDATA%\Unimux`.
- **Agent hooks** in an installed build run `node.exe` from PATH, or `Unimux.exe` itself when Node.js isn't installed, with the CLI in `resources\app.asar.unpacked\bin`. `Unimux.exe` runs only that exact script as a hook (`entryMode.ts`); any other path starts the app.

## Known limits

- A process running as the same OS user can read `control.json` and get the app credential. Pane tokens limit what well-behaved agents can do and contain mistakes. They don't stop hostile code running as the same user. A pipe ACL restricted to the user's SID is the unscheduled "strict pipe ACL" item.
- The host's single-instance lock is a pipe with a fixed name per user and data folder (`unimux-<user-hash>-host-<folder-hash>`). It serves nothing (every connection is closed at once), so it leaks no access, but another local user who creates that name first could stop Unimux from starting its host (denial of service only).
- Terminal scrollback is saved to disk (`scrollback/` in the user data folder, the per-user AppData ACL) so it can be shown again after a restart (C2). It can contain whatever the terminals showed, secrets included. Settings → "Restore Scrollback after Restart" turns this off and deletes the saved files.
- Browser panes share one persistent partition, so they share cookies and logins with each other, but not with the app.
