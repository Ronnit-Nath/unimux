# Unimux Roadmap

Electron + React + TypeScript + xterm.js + node-pty.

## How to work through this file

- Work through the phases in order.
- For each phase: write a short plan first, then implement, add tests, and run `npm run typecheck`, `npm run build` and `npm test`.
- One commit per item.
- Tick each item here when it's done (`[x]`).
- Stop with a summary at the end of each phase before starting the next.

---

## Phase A: Clean-up and security (do first)

- [ ] **A1. Use only unimux names**
  - Keep only the unimux CLI wrappers (`bin/unimux`, `bin/unimux.cmd`, `bin/unimux.js`) and `UNIMUX_*` environment variables.
  - Delete any other CLI wrapper names and environment variable aliases.

- [ ] **A2. Lock the control pipe**
  - Random 32-byte token per app launch, passed to panes only as `UNIMUX_TOKEN`. Every control request must include it.
  - Pipe name `\\.\pipe\unimux-<user-sid-hash>-<random>`, passed as `UNIMUX_SOCKET`. Remove the fixed `\\.\pipe\unimux` name.
  - Pipe ACL restricted to the current Windows user (Unix socket: mode 0600 in a 0700 directory).
  - Rate- and size-limit messages; reject malformed JSON cleanly.
  - Tests: no token, wrong token and oversized message are rejected; the correct token works.

- [ ] **A3. Electron hardening**
  - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Typed preload API only.
  - `<webview>` in its own partition (`persist:browser`) with no access to app APIs. Block `file://` and internal URLs. Deny permission requests (camera, mic, etc.) by default, with a prompt.
  - `setWindowOpenHandler`: external links open in the system browser. `will-navigate`: block navigation of app windows.
  - Strict Content-Security-Policy for the renderer.
  - CLI `browser eval` off by default. Enable per session with a confirm dialog showing the script.
  - Check: go through Electron's security checklist and list each item as pass or fail.

---

## Phase B: Agent awareness (the core feature)

- [ ] **B1. Pane states**
  - Four states per pane: waiting (amber ●), running (spinner), error (red ✕), idle (grey ○).
  - Shown on the pane title, sidebar card and tab, with a "N need you" count in the title bar.
  - Sources, in priority order:
    1. `unimux status waiting|running|done|error "<message>"` and `unimux notify` from inside a pane.
    2. OSC 9 / 99 / 777 notifications and BEL.
    3. Process tree: child processes running = running; agent exited with a non-zero code = error, zero = idle.
    4. Output quiet for about 2 s after a burst = maybe waiting.
    5. Prompt patterns on the last screen lines: `[y/n]`, `(y/N)`, "Apply this edit?", "❯ Yes", "Do you want to".
  - The detector is read-only and stores only the state label and a one-line message, never screen content.
  - Tests: each source on its own, and priority when sources disagree.

- [ ] **B2. Claude Code and Codex integration**
  - Settings button "Connect Claude Code": shows a diff, backs up `~/.claude/settings.json`, then adds hooks that run `unimux status waiting "<message>"` on Notification and `unimux status done` on Stop, only when `UNIMUX_SOCKET` is set.
  - Undo removes exactly what was added.
  - Same for Codex's notify setting.
  - Hooks do nothing outside Unimux.
  - Tests: install, uninstall, re-install without duplicates, existing user hooks preserved.

- [ ] **B3. Getting your attention**
  - Waiting pane: amber ring that pulses (static ring with reduced motion). Sidebar card badge with the message.
  - Jump to waiting: `Ctrl+Shift+U`, cycling oldest first.
  - Notification drawer (`Ctrl+Shift+I`): pane, message and time for each alert. Enter or click jumps to the pane. Mark read; clear all.
  - When the window isn't focused: Windows toast (clicking it focuses the pane) and taskbar flash (`BrowserWindow.flashFrame`). Optional sound.
  - Each alert type can be turned off in Settings. Do-not-disturb toggle.
  - Escalation: if an agent waits more than N minutes (default 5), notify again once.
  - Check: an E2E test where `unimux status waiting` from a pane triggers the ring, badge, drawer entry and taskbar flash.

- [ ] **B4. Exited agents**
  - When a pane's process exits, keep the pane and its output.
  - Show a bar with the exit code and Restart, Resume (runs the agent's resume command, e.g. `claude --continue`) and Close buttons.

---

## Phase C: Agents survive closing the window

- [ ] **C1. Background host**
  - Move PTY ownership out of the Electron main process into a separate Node process, `unimux-host`, started detached on first launch. It owns all PTYs, scrollback, states and the control pipe.
  - The Electron app is a client: it attaches over the locked pipe, gets the layout and replay history, and streams output.
  - Closing the window detaches; agents keep running.
  - Tray icon showing "N running, M waiting", with Open and Quit all. Quit all asks for confirmation if agents are running.
  - Versioned JSON-lines protocol, documented in `docs/PROTOCOL.md`, so another host could replace this one later.
  - Tests: close the app mid-output and reattach, and the output is complete. A host crash shows a clear error and offers a restart.

- [ ] **C2. Restore after reboot**
  - On host start with no live sessions, restore layout, folders, titles and scrollback from the session store.
  - Offer to relaunch each agent with its resume command. Never automatic.

---

## Phase D: Worktrees and fleet

- [ ] **D1. New agent + worktree (`Ctrl+Shift+N`)**
  - Pick a repo, a branch name and an agent (Claude Code, Codex, shell).
  - Runs `git worktree add` under `<repo>/../<repo>-worktrees/<branch>`, opens a pane there and starts the agent.
  - The sidebar groups agents by repo.
  - On close: keep or remove the worktree, with a warning if it's dirty or unpushed.

- [ ] **D2. Fleet view (`Ctrl+Shift+A`)**
  - A grid of every agent across workspaces: state, last message, branch, dirty/ahead status and time in its current state.
  - Click to jump. Filter by state. Waiting agents sort first.

---

## Phase E: More features

- [ ] **E1. Review an agent's work**
  - Per-agent diff panel: `git diff` of its worktree against its base branch, with a file list and a side-by-side view.
  - Buttons: Commit (with a message box), Push, Open PR (via `gh` if installed), Discard (with confirmation).
  - Badge on the agent's card when its worktree has uncommitted changes.

- [ ] **E2. Quick reply**
  - From the drawer or a toast, see the last lines of the waiting prompt and answer without switching panes.
  - Buttons for detected choices (Yes/No, numbered options), or a text box. Sends keystrokes to that pane.
  - Never answers automatically.

- [ ] **E3. Workspace recipes**
  - Optional `unimux.json` in a repo describing panes, layout, commands, agents, environment variables and a browser URL.
  - "Open recipe" sets all of it up; "Save current as recipe" writes one.
  - Validate against a JSON schema and show errors clearly.

- [ ] **E4. Dev server awareness**
  - When a pane starts listening on a port, show a `:port` chip and offer once per port to open it in a browser split.
  - Optional: reload the browser pane when the server restarts.

- [ ] **E5. Search everywhere (`Ctrl+Shift+G`)**
  - Search every pane's scrollback across all workspaces. Results grouped by pane; Enter jumps to the line.

- [ ] **E6. Smart links**
  - Detect file paths with line numbers in output (`src/a.ts:42:7`). Ctrl+click opens them in VS Code (`code -g`) or the configured editor.
  - URLs open in the browser pane or the system browser (setting).
  - Pane context menu: Open folder in Explorer, Open in VS Code, Copy path.

- [ ] **E7. Broadcast input**
  - Select several panes and type into all of them at once, with a clear banner while it's on and Esc to stop.
  - Never includes panes you didn't select.

- [ ] **E8. Snippets**
  - Saved commands and prompts in the palette (e.g. "run tests", "review this diff").
  - Send to the focused pane or to every selected agent.
  - Variables such as `{branch}` and `{cwd}`.

- [ ] **E9. Activity timeline**
  - Per agent: a list of state changes and notifications with times ("waiting 2m", "error: npm test failed").
  - Export as text.

- [ ] **E10. Automation hooks**
  - Settings: run a command on events (agent waiting, done or error; port opened), with the event data as environment variables. Example: a webhook that sends a phone notification. Off by default, with a test button.
  - CLI additions:
    - `unimux run --workspace <name> -- <command>`
    - `unimux wait --pane <id> --state waiting|done` (blocks until that state)
    - `unimux list --json`

- [ ] **E11. Pane and workspace basics**
  - Rename panes, pin a pane, colour-tag workspaces, duplicate a pane (same folder and shell), move a pane to another workspace, swap panes by dragging.
  - Drag a file onto a pane to paste its quoted path.
  - Export a pane's scrollback to a `.txt` file.

- [ ] **E12. Accessibility**
  - Screen reader announcements for state changes ("api-refactor is waiting: apply edit?").
  - Full keyboard access to every panel and dialog.
  - Respect reduced motion.

---

## Phase F: Quality

- [ ] Playwright E2E tests for Electron covering every feature above.
- [ ] Unit tests for every CLI command, the session store (including a corrupt file), the browser bridge, shell profiles, recipes and hooks.
- [ ] WebGL: browsers cap WebGL contexts at about 16. Fall back to the DOM/canvas renderer beyond the cap; test with 24 panes.
- [ ] Clear error states with no crashes: shell fails to start, pipe drops, host missing, corrupt files.

---

## Phase G: Shipping

- [ ] electron-builder: NSIS installer and portable zip for Windows x64, SHA-256 checksums, auto-update via GitHub Releases.
- [ ] README: what it is, a GIF, install steps, keys, Claude Code connect steps, and security notes (unsigned build, SmartScreen warning).
- [ ] CHANGELOG and version tags.

---

## Keyboard shortcuts

All rebindable in Settings, with clashes shown. The shortcuts modal lists all of them.

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+D` | Split right |
| `Ctrl+Shift+S` | Split down |
| `Alt+Arrows` | Move focus |
| `Alt+Shift+Arrows` | Resize pane |
| `Alt+1`–`9` | Jump to pane |
| `Ctrl+Shift+Z` | Zoom |
| `Ctrl+Shift+W` | Close pane |
| `Ctrl+Shift+K` | Clear scrollback |
| `Ctrl+Shift+B` | Toggle sidebar |
| `Ctrl+Shift+U` | Jump to waiting agent |
| `Ctrl+Shift+I` | Notifications |
| `Ctrl+Shift+P` | Command palette |
| `Ctrl+Shift+T` | New tab |
| `Ctrl+Tab` | Next tab |
| `Ctrl+Shift+N` | New agent + worktree |
| `Ctrl+Shift+A` | Fleet view |
| `Ctrl+Shift+F` | Find |
| `Ctrl+Shift+G` | Search all panes |
| `Ctrl+Shift+L` | Browser split |
