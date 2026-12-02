# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Unimux is a cmux-inspired Electron app: a terminal + embedded-browser workspace multiplexer with a vertical workspace sidebar, recursive split panes, and a CLI (`unimux`) that controls the running app over a named pipe / Unix socket. Primary target is Windows (ConPTY via `@lydell/node-pty`), with macOS/Linux code paths.

## Commands

```bash
npm install
npm start                 # build renderer + electron main, then launch Electron
npm run build             # vite build (-> dist/) + tsc -p tsconfig.electron.json (-> dist-electron/)
npm run typecheck         # typechecks BOTH tsconfigs (renderer and electron/main)
npm test                  # vitest run
npx vitest run tests/splitTree.test.ts          # single test file
npx vitest run -t "some test name"              # single test by name
```

There is no lint script.

Dev with HMR: `npm run dev` only starts the Vite server on port 5173 (strictPort). The main process loads `VITE_DEV_SERVER_URL` if set, otherwise `dist/index.html`, so for HMR run `npm run build:electron`, then launch `electron .` with `VITE_DEV_SERVER_URL=http://localhost:5173`. Changes to `electron/` or `src/shared/` always require `npm run build:electron` (main runs from compiled `dist-electron/`).

Component tests run in happy-dom: put `// @vitest-environment happy-dom` at the top of a `.tsx` test and stub `window.unimux` (see `tests/browserSurface.test.tsx`).

`tests/controlServer.test.ts` is an integration test: it mocks `electron`, starts a real `ControlServer` on a pipe, spawns real PTYs, and shells out to `bin/unimux.js` with `--socket ... --json`.

## Architecture

Three layers, with **all authoritative state in the main process**:

- **`electron/main/`** (CommonJS, compiled by `tsconfig.electron.json`)
  - `index.ts` — wires everything: `MuxStateManager`, `PtyManager`, `ControlServer`, IPC handlers (`mux:*`, `pty:*`, `win:*`, `browser:*`), global keyboard shortcuts (intercepted via `before-input-event` on the window *and* every `<webview>`, then sent to the renderer as `mux:shortcut` actions), and a 4.5s metadata poll.
  - `muxState.ts` — `MuxStateManager` (EventEmitter) owns workspaces, surfaces, notifications, settings, metadata. Every mutation calls `emitChanged()`, which debounces a save to disk and emits `'changed'` with a full `MuxStateSnapshot`; `index.ts` forwards that to the renderer as `mux:state`.
  - `ptyManager.ts` — one PTY per terminal surface, keyed by `surfaceId`, **started by main** (`reconcile()`, driven by `wireSurfacesToPtys` in `surfaceLifecycle.ts` on every `'changed'`). Injects `UNIMUX_SOCKET/TOKEN/WORKSPACE_ID/PANE_ID/SURFACE_ID` (`buildPtyEnv`), prepends `bin/` to `PATH`, applies shell integration. Feeds output to a `ScreenModel` (`screenModel.ts`, `@xterm/headless` + serialize addon, 5000 lines) used by `readScreen()` and `attach()` (replay), to `OscStreamParser`, and to a `ShellTracker`. Events: `data (sid, data, seq)`, `exit`, `osc`, `shell (sid, ShellChange)`. The "[Process exited]" notice is written into the stream by main.
  - `oscParser.ts` — streaming OSC parser (0/2 title, 7 and 9;9 cwd, 9;4 progress, 9/99/777 notifications, 133/633 shell-integration marks, BEL). Events are translated into state changes in `wirePtyEvents()` in `index.ts`.
  - `shellIntegration.ts` — `applyShellIntegration` (PowerShell: `-NoExit -EncodedCommand` of `shell-integration/unimux.ps1`, so execution policy doesn't apply and the profile still loads; the command-start marker comes from wrapping PSReadLine's `PSConsoleHostReadLine`, never from key-handler cmdlets whose parameters differ between PSReadLine versions; every step is in try/catch so the script never prints an error; Git Bash: `--init-file shell-integration/unimux.bash -i`, which sources the login files itself; cmd: markers in `PROMPT`, no exit codes) and `ShellTracker` (prompt/running phase; a finish marker only counts after a command-start). Setting: `shellIntegration` (new terminals only).
  - `controlServer.ts` — the control pipe, protocol v1 (`docs/PROTOCOL.md`; constants, line reader and rate limiter in `controlProtocol.ts`): newline-delimited JSON, `hello{protocol, token}` first, then `request`/`response` with typed error codes. Random per-run pipe name from `createControlSocketPath()`, no fixed alias. `dispatch(command, args, caller)` is the single switch of all CLI commands; `authorize()` enforces pane permissions before it.
  - `controlAuth.ts` — the app token (written to the user-only `userData/control.json` by `controlFile.ts`, for the CLI outside Unimux) and per-surface pane tokens (`UNIMUX_TOKEN`, issued in `PtyManager.spawn`, revoked in `PtyManager.kill`).
  - `workspaceTracker.ts` — polls git status, listening ports (`netstat` on Windows, `lsof` elsewhere), and the process table. On Windows `ProcessSnapshotter` keeps **one** hidden `powershell.exe` that compiled a Toolhelp32 snapshot class and answers on stdin (falls back to a one-shot WMI query). `shouldPollProcessTree` skips most polls while every shell sits at its prompt. Gives `activeProcess` per workspace and `foreground` per surface (`pickForeground`).
  - `sessionStore.ts` — atomic JSON persistence of `settings.json` / `session.json` in Electron `userData`; clamps numeric settings on load.
- **`electron/preload/index.ts`** — exposes `window.unimux` (`UnimuxApi`) via `contextBridge`. Adding a new main-process operation means: method on `MuxStateManager` → `ipcMain.handle` in `index.ts` → entry in `UnimuxApi` + `api` here (and possibly a `controlServer` command + `bin/unimux.js` case).
- **`src/renderer/`** (React 19 + Zustand, bundled by Vite)
  - The renderer is a view: `useMuxStore` just holds the latest snapshot from main plus local overlay UI state. Components call `window.unimux.*` and wait for the next `mux:state` push rather than mutating state locally.
  - `services/terminalRegistry.ts` — singleton that owns xterm `Terminal` instances outside React. Each terminal lives in a detached `hostEl` that is re-parented into whichever container `TerminalSurface` mounts, so terminals survive layout changes (splits, swaps, zoom) without losing scrollback. It never starts PTYs: on first mount it calls `pty:attach`, writes the replay, and from then on writes only `pty:data` chunks with `seq` above the replay's (chunks arriving meanwhile are buffered).
  - `services/browserBridge.ts` — registry of mounted `<webview>` elements. CLI `browser ...` commands go ControlServer → `forwardBrowserBridge` (main) → `browser:bridge-request` IPC → this service → `browser:bridge-response`, with an 8s timeout in main.
- **`src/shared/`** — compiled into *both* builds (imported as `@shared/*` in the renderer, by relative path `../../src/shared/...` from electron). `types.ts` (all shared types), `splitTree.ts` (pure, immutable binary layout-tree ops: split/remove/swap/focus-direction/ratios — this is where layout logic belongs and is unit tested), `themes.ts` (theme palettes, `DEFAULT_SETTINGS`, workspace colors).

### Data model

`Workspace.root` is a `LayoutNode` binary tree of `split` nodes and `pane` leaves. A pane holds an ordered list of `surfaceIds` + `activeSurfaceId` (tabs). Surfaces (`terminal` | `browser`) live in a flat `surfaces` record keyed by id, separate from the tree. Closing a workspace/pane returns the removed surface ids so the caller can kill their PTYs.

### CLI

`bin/unimux.js` is plain CommonJS Node with no dependencies (not compiled). It maps CLI args to `{command, args}`, always attaching `callerWorkspaceId/PaneId/SurfaceId` from env (the server ignores them for pane tokens). Inside a pane it uses `UNIMUX_SOCKET` + `UNIMUX_TOKEN` and never falls back to `control.json`; outside it reads `control.json` (`UNIMUX_CONTROL_FILE` overrides the path); `--socket` overrides the pipe. It keeps its own copy of `PROTOCOL_VERSION`. Only unimux names exist: no `cmux` wrapper or `CMUX_*` aliases (A1). New CLI commands need a case both here (arg mapping + help text) and in `ControlServer.dispatch()`, plus a pane-permission decision: only commands in `SELF_COMMANDS` (report about, read or type into the caller itself) run without the user's grant; anything touching other panes, the layout or browsers stays out of it.

## Notes

- **Electron 45** (Node 24, so `@types/node` 24). Since Electron 42 the binary isn't downloaded at `npm install`; the first run of `node_modules/.bin/electron` downloads it. A running Unimux started from this folder locks `node_modules/electron`, so close it before reinstalling Electron. The sandboxed preload may only `require('electron')` (no `Buffer`, `setImmediate`, `events`, `timers`, `url`): keep preload imports type-only apart from `electron`. In the main process `clipboard` is async (W3C-style) since 44.
- `dist/` and `dist-electron/` are build outputs (gitignored); edit sources under `src/` and `electron/`.
- Renderer tsconfig has `noUnusedLocals`/`noUnusedParameters`; run `npm run typecheck` since `vite build` doesn't typecheck.
- `resolveProjectRoot()` in `index.ts` assumes the compiled layout `dist-electron/electron/main/index.js` (three levels up) to find `bin/`, `shell-integration/` and `dist/`. Packaging (G) must ship `shell-integration/` unpacked, like `bin/`.

## Known pitfalls / design facts (current code)

These describe the code as it is now; several are scheduled to change (see `ROADMAP.md`).

- **Main starts PTYs (A4)**: a terminal surface gets its shell when it's created (including restored sessions at launch), at 80x24 until a renderer fits it. The renderer only attaches. Subscribe `wireSurfacesToPtys` before the `mux:state` forwarder. Exited PTYs stay (output visible) until the surface closes; there's no restart yet (B4). All workspaces are mounted; inactive ones are just `display:none`, so every terminal gets an xterm and a WebGL context.
- **CLI targeting**: commands resolve their target with `ControlServer.resolveTarget()`: `--surface` > `--pane` > `--workspace` > the caller's `callerSurfaceId` (from `UNIMUX_SURFACE_ID`) > the active workspace. A stale caller id is an error. New commands must use `target()` in `dispatch`, never `mux.getWorkspace(str('workspace'))`: `getWorkspace(undefined)` returns the *active UI* workspace, which is the wrong pane for a background agent. `list-notifications`/`clear-notifications` stay global unless `--workspace` is given.
- **Shortcuts live in `src/shared/shortcuts.ts`** (`SHORTCUT_DEFS`). Main's `handleShortcutInput` (`before-input-event`, on the window and every webview) intercepts `matchAppShortcut()` hits and `preventDefault`s them, so the page never sees them; `terminalRegistry`'s xterm key handler skips the same chords via `matchShortcut()`. Never hardcode key checks in either place: add a def instead, and handle its action in `App.tsx`'s `onShortcutAction`. User overrides live in `settings.shortcuts` (sanitized by `sanitizeShortcutOverrides` on load and on `updateSettings`); main applies them through `ShortcutRouter` (`electron/main/shortcutRouter.ts`), the renderer in `terminalRegistry.updateSettingsAndTheme`. While Settings records a key, `setShortcutRecording(true)` pauses main's intercept (reset on renderer reload). Bindable keys need Ctrl or Alt (or an F-key), never Ctrl+Alt+character (that's AltGr on Windows), max 4 per action (`unbindableReason`, `canAddChord`). The editor builds edits on a `ShortcutDraft` (`src/renderer/services/shortcutDraft.ts`), not on the lagging `settings.shortcuts` prop. `useMuxStore.setSnapshot` keeps `settings.shortcuts`' identity while its content is unchanged. Show key hints with `useShortcutHint()`, never literal "Ctrl+X" strings. Letters match by typed key, digits/punctuation by physical `code` (Shift changes `key`). `scope: 'terminal'` chords (copy/paste) are not intercepted by main. The current bindings deliberately take Ctrl+D/W/K/B/N/T/1-9/Tab from the shell. There is **no application menu** on Windows/Linux (`electron/main/appMenu.ts`): the default menu's accelerators (Ctrl+W closes the window, Ctrl+R reloads) would fire for any key the app doesn't intercept, e.g. one the user unbound. Don't add a menu with accelerators.
- **Browser panes**: the `<webview>`'s `src` is set once, from the URL at mount. `BrowserSurface.url` is a record of where the page is (it echoes back after every navigation); never bind it to `src`, or each echo navigates again and aborts the load in progress. Navigate with `loadURL` (address bar, `browserBridge`).
- **Paste** goes through `terminal.paste()` (bracketed paste mode). Never write clipboard text straight to the PTY.
- **State updates broadcast the full `MuxStateSnapshot`** on every change. `setMetadata` only emits when the metadata changed. Shell-integration transitions update `TerminalSurface.shell` (`phase`, `lastExitCode`; not saved), two updates per command.
- **`read-screen`** reads the headless screen model: logical lines (soft wraps joined), `\r` overwrites and cursor moves applied, the alternate screen while a TUI runs. Every PTY chunk is parsed in main as well as in the renderer (moves to the host in C1).
- **Terminal tab titles** are "<folder> · <shell>" (`src/shared/terminalTitle.ts`), following the cwd. A title a program sets (OSC 0/2) is kept in `TerminalSurface.programTitle` and shown until its command finishes (shell integration); titles a shell sets about itself (ConPTY's exe path, Git Bash's `MINGW64:<cwd>`) are dropped by `isShellDefaultTitle`. Set titles through `MuxStateManager.setTerminalProgramTitle` / a `cwd` patch, never by writing `title` directly. `customTitle` (user rename) always wins.
- **Pane states (B1)** live in `electron/main/paneStates.ts` (`PaneStateTracker`, fed from `index.ts`: PTY data/input/exit, shell marks, OSC notify/BEL, the metadata poll's `agents` and `unimux status`/`notify` via `onPaneReport`). The result is `TerminalSurface.agent` (not saved). Claim priority: report > notify > agent exit > prompt/quiet heuristics > agent running; heuristics only refine "running". Only a fixed label and one-line message are stored, never screen text. Agents are found anywhere on the foreground chain (`pickAgent`), names from `settings.agentProcessNames`. Renderer helpers (counts, glyphs) are in `src/shared/paneStates.ts`. The running glyph is static: only the waiting pulse may animate (B3).
- **Statuses, progress and logs are per workspace**, not per pane (the B1 pane state is the per-pane one). Notifications are capped at 120 and not saved. Scrollback isn't saved; restored terminals start fresh shells.
- **Control pipe (A2)**: a token is required. Pane tokens act only on themselves unless the user grants control (`TerminalSurface.controlGranted`, set via `mux:set-control-grant` → `setSurfaceControlGrant`, shown as an amber shield on the tab, not restored from sessions). `mux:update-surface` goes through `sanitizeRendererSurfacePatch`, so the renderer can't set grants. 1 MiB message cap, per-credential rate limit, 64-connection cap. A same-user process that reads `control.json` gets the app credential: pane tokens limit well-behaved agents and mistakes, not hostile same-user code (the strict ACL is the unscheduled item).
- **Electron hardening (A3, `docs/SECURITY.md`)**: policy lives in `electron/main/security.ts` (pure, tested). The renderer is sandboxed (`mainWindowWebPreferences`). **Every IPC channel must be registered with `ipcHandle`/`ipcOn` and have an entry in `IPC_SCHEMAS`** (a test checks every preload channel has one); sender must be the app page's main frame. Webviews: `partition={BROWSER_PARTITION}` (`persist:browser`), locked by `hardenWebviewAttach` in `will-attach-webview`, http(s)/`about:blank` only (`isAllowedBrowserUrl` in `src/shared/urlPolicy.ts`, also used by the address bar and the CLI), default-deny permissions with a prompt (`decidePermission`). The app window can't navigate; all window.open is denied and only http(s) goes to `shell.openExternal`. CSP comes from `cspHtmlPlugin` (`src/shared/csp.ts`) in `vite.config.ts`. Packaged builds ignore `VITE_DEV_SERVER_URL`. `browser eval` needs `onConfirmBrowserEval` (dialog: Deny / Run Once / Allow for This Session). Settings patches go through `sanitizeSettingsPatch`.
- `@lydell/node-pty` ships N-API prebuilds, so it also runs in plain Node / `ELECTRON_RUN_AS_NODE` (relevant to the C1 host).
- Dead or unused code: the `confirmCloseRunningPane` setting, `Surface.lastExitCode` (stored but never shown; B4 uses it).

## Decisions (agreed with the user)

- **Windows is the only target.** Don't deliberately break macOS/Linux paths, but don't spend time testing them.
- **Work from `ROADMAP.md`** in order (it's in the repo root): one commit per item, unit tests written with each item, run typecheck + build + test, stop at the end of each phase. Don't start a phase until the user says so.
- **Agent** = a terminal surface whose foreground process is a known agent (`claude`, `codex`, `aider`, `gemini`, `opencode`; configurable), or any surface that reports via `unimux status`. Pane state is tracked per surface.
- **Control pipe (A2)**: random pipe name + token + libuv's default DACL (a strict native ACL is a later, unscheduled item). Versioned protocol documented in `docs/PROTOCOL.md`, designed so the C1 host reuses it.
- **Per-pane tokens**: by default a pane can only report about, read and type into itself (`status`, `notify`, `progress`, `log`, its own `read-screen`, `send`/`send-key` to itself). Controlling other panes or browser panes needs a per-pane permission the user grants, shown clearly in the UI. The app's own credential is never exposed to panes.
- **Shortcuts**: keep the current bindings exactly as they are (Ctrl+D, Ctrl+W, Ctrl+K, Ctrl+B, Ctrl+N, Ctrl+T, Ctrl+1–9, Ctrl+Tab, etc.). New features use the non-clashing keys in the `ROADMAP.md` table (e.g. Ctrl+Shift+J for jump to waiting). Avoid Ctrl+Alt combos (AltGr). Every key is rebindable in Settings (A0). The main intercept list and the xterm passthrough list must always match: a key is either an app shortcut or goes to the terminal, never half of each.
- **C1**: closing the window keeps Electron alive in the tray. The detached `unimux-host` exists so agents survive quitting, crashes and updates. Quit asks "Keep N agents running in the background" or "Stop all".
- **D1** creates a new workspace per worktree.
- **Packaging (G)**: CLI wrappers run `unimux.js` with the bundled Electron binary and `ELECTRON_RUN_AS_NODE=1`; B2 hook commands use an absolute path to the CLI.
