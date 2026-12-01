# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Unimux is a cmux-inspired Electron app: a terminal + embedded-browser workspace multiplexer with a vertical workspace sidebar, recursive split panes, and a CLI (`unimux` / `cmux` alias) that controls the running app over a named pipe / Unix socket. Primary target is Windows (ConPTY via `@lydell/node-pty`), with macOS/Linux code paths.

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

`tests/controlServer.test.ts` is an integration test: it mocks `electron`, starts a real `ControlServer` on a pipe, spawns real PTYs, and shells out to `bin/unimux.js` with `--socket ... --json`.

## Architecture

Three layers, with **all authoritative state in the main process**:

- **`electron/main/`** (CommonJS, compiled by `tsconfig.electron.json`)
  - `index.ts` — wires everything: `MuxStateManager`, `PtyManager`, `ControlServer`, IPC handlers (`mux:*`, `pty:*`, `win:*`, `browser:*`), global keyboard shortcuts (intercepted via `before-input-event` on the window *and* every `<webview>`, then sent to the renderer as `mux:shortcut` actions), and a 4.5s metadata poll.
  - `muxState.ts` — `MuxStateManager` (EventEmitter) owns workspaces, surfaces, notifications, settings, metadata. Every mutation calls `emitChanged()`, which debounces a save to disk and emits `'changed'` with a full `MuxStateSnapshot`; `index.ts` forwards that to the renderer as `mux:state`.
  - `ptyManager.ts` — one PTY per terminal surface, keyed by `surfaceId`. Injects `UNIMUX_SOCKET/WORKSPACE_ID/PANE_ID/SURFACE_ID` (+ `CMUX_*` aliases) and prepends `bin/` to `PATH`. Keeps a plain-text screen buffer (for `read-screen`) and raw history (replayed when a renderer re-spawns an existing surface). Pipes output through `OscStreamParser`.
  - `oscParser.ts` — streaming OSC parser (0/2 title, 7 and 9;9 cwd, 9;4 progress, 9/99/777 notifications, BEL). Events are translated into state changes in `wirePtyEvents()` in `index.ts`.
  - `controlServer.ts` — newline-delimited JSON RPC (`{id, command, args}` → `{id, ok, data|error}`) over a pid-scoped pipe (`\\.\pipe\unimux-<pid>` / `/tmp/unimux-<pid>.sock`) plus a best-effort well-known alias (`\\.\pipe\unimux` / `/tmp/unimux.sock`). `dispatch()` is the single switch of all CLI commands.
  - `workspaceTracker.ts` — polls git status, listening ports (`netstat` on Windows, `lsof` elsewhere), and child processes per workspace.
  - `sessionStore.ts` — atomic JSON persistence of `settings.json` / `session.json` in Electron `userData`; clamps numeric settings on load.
- **`electron/preload/index.ts`** — exposes `window.unimux` (`UnimuxApi`) via `contextBridge`. Adding a new main-process operation means: method on `MuxStateManager` → `ipcMain.handle` in `index.ts` → entry in `UnimuxApi` + `api` here (and possibly a `controlServer` command + `bin/unimux.js` case).
- **`src/renderer/`** (React 19 + Zustand, bundled by Vite)
  - The renderer is a view: `useMuxStore` just holds the latest snapshot from main plus local overlay UI state. Components call `window.unimux.*` and wait for the next `mux:state` push rather than mutating state locally.
  - `services/terminalRegistry.ts` — singleton that owns xterm `Terminal` instances outside React. Each terminal lives in a detached `hostEl` that is re-parented into whichever container `TerminalSurface` mounts, so terminals survive layout changes (splits, swaps, zoom) without losing scrollback or re-spawning PTYs.
  - `services/browserBridge.ts` — registry of mounted `<webview>` elements. CLI `browser ...` commands go ControlServer → `forwardBrowserBridge` (main) → `browser:bridge-request` IPC → this service → `browser:bridge-response`, with an 8s timeout in main.
- **`src/shared/`** — compiled into *both* builds (imported as `@shared/*` in the renderer, by relative path `../../src/shared/...` from electron). `types.ts` (all shared types), `splitTree.ts` (pure, immutable binary layout-tree ops: split/remove/swap/focus-direction/ratios — this is where layout logic belongs and is unit tested), `themes.ts` (theme palettes, `DEFAULT_SETTINGS`, workspace colors).

### Data model

`Workspace.root` is a `LayoutNode` binary tree of `split` nodes and `pane` leaves. A pane holds an ordered list of `surfaceIds` + `activeSurfaceId` (tabs). Surfaces (`terminal` | `browser`) live in a flat `surfaces` record keyed by id, separate from the tree. Closing a workspace/pane returns the removed surface ids so the caller can kill their PTYs.

### CLI

`bin/unimux.js` is plain CommonJS Node with no dependencies (not compiled). It maps CLI args to `{command, args}`, always attaching `callerWorkspaceId/PaneId/SurfaceId` from env, and resolves the socket from `--socket`, `UNIMUX_SOCKET`, `CMUX_SOCKET_PATH`, then the well-known alias. New CLI commands need a case both here (arg mapping + help text) and in `ControlServer.dispatch()`.

## Notes

- `dist/` and `dist-electron/` are build outputs; edit sources under `src/` and `electron/`.
- Renderer tsconfig has `noUnusedLocals`/`noUnusedParameters`; run `npm run typecheck` since `vite build` doesn't typecheck.
- `resolveProjectRoot()` in `index.ts` assumes the compiled layout `dist-electron/electron/main/index.js` (three levels up) to find `bin/` and `dist/`.
