# Unimux Roadmap

Electron + React + TypeScript + xterm.js + node-pty.

**Target platform: Windows only for now.** Don't deliberately break macOS/Linux code paths, but don't spend time testing them.

## How to work through this file

- Work through the phases in order.
- For each phase: write a short plan first, then implement, add tests, and run `npm run typecheck`, `npm run build` and `npm test`.
- **Unit tests are written with each item**, not saved for Phase F. An item isn't done until its tests are in.
- One commit per item.
- Tick each item here when it's done (`[x]`).
- Stop with a summary at the end of each phase before starting the next.

## Definitions

- **Agent**: a terminal surface whose foreground process is a known agent (`claude`, `codex`, `aider`, `gemini`, `opencode`; the list is configurable in Settings), or any surface that reports via `unimux status`.
- **Pane state**: one of waiting, running, error or idle (see B1). Tracked per terminal surface, not per workspace.

---

## Phase A: Clean-up and security (do first)

- [x] **A0. Foundations and urgent fixes**
  - [x] `git init`, `.gitignore`, `.gitattributes`, baseline commit.
  - [x] CLI commands target the **calling pane** by default. When `--workspace`/`--pane`/`--surface` are absent, `send`, `send-key`, `read-screen`, `notify`, `set-status`, `log`, `set-progress` etc. resolve from the caller's `UNIMUX_SURFACE_ID`/`UNIMUX_WORKSPACE_ID`, not the workspace the user is looking at. Notifications from a background pane go to that pane and stay unread.
  - [x] Paste uses bracketed paste mode (`terminal.paste()`), so a multi-line paste doesn't run each line at once.
  - [x] **Keep the current shortcuts exactly as they are** (see the table at the end of this file).
  - [x] **One shared shortcut map** (`src/shared/shortcuts.ts`), used by both main's `before-input-event` intercept and the xterm key handler's passthrough list, so every key is either an app shortcut or reaches the terminal, never half of each. Fixed: xterm swallowed Ctrl+Shift+K with no action (now Clear scrollback); Ctrl+Shift+] / [ never matched because Shift turns the key into } / {.
  - [x] Rebindable shortcuts in Settings, with clashes shown, so any key (including Ctrl+D/W/K/B/N/T) can be changed or freed for the shell. If this is large, it gets its own commit straight after A0.
  - Tests: caller-pane targeting (from the right pane, the wrong pane, and explicit flags); every key in the map is intercepted by main *and* skipped by xterm, and no other key is; no clashes in the default map; a rebound key moves in both places.

- [x] **A1. Use only unimux names**
  - Keep only the unimux CLI wrappers (`bin/unimux`, `bin/unimux.cmd`, `bin/unimux.js`) and `UNIMUX_*` environment variables.
  - Delete any other CLI wrapper names and environment variable aliases (`bin/cmux*`, `CMUX_*`, `CMUX_SOCKET_PATH`, the `cmux` bin in package.json, "cmux-compatible" wording).

- [x] **A2. Lock the control pipe**
  - **Versioned protocol.** JSON lines with a protocol version and a hello/handshake, documented in `docs/PROTOCOL.md`. Design it now so C1's host reuses it unchanged.
  - Pipe name `\\.\pipe\unimux-<user-hash>-<random>`, passed as `UNIMUX_SOCKET`. Remove the fixed `\\.\pipe\unimux` name.
  - Access control: random name + token + libuv's default pipe DACL (other non-admin users get read-only access, so they can't send requests). Unix socket: mode 0600 in a 0700 directory.
  - **Per-pane tokens.** Each pane gets its own random token as `UNIMUX_TOKEN`; the server maps token → surface. By default a pane can only report about, read and type into **itself**: `status`, `notify`, `progress`, `log`, its own `read-screen`, `send`/`send-key` to itself.
  - Controlling other panes (`send`, `send-key`, `read-screen` of another pane, splits, closing) or browser panes needs a **permission the user grants per pane**. It's shown clearly in the UI (badge on the pane, toggle in the pane menu) and can be revoked.
  - The Electron app and any external CLI use a separate app-level credential with full rights, never exposed to panes.
  - Rate- and size-limit messages; reject malformed JSON cleanly.
  - Tests: no token, wrong token and oversized message are rejected; **a process without the token can't send commands**; the correct token works; a pane token can't act on another pane without the grant, and can after it.

- [x] **A3. Electron hardening**
  - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Typed preload API only. Validate IPC arguments and the sender frame.
  - `<webview>` in its own partition (`persist:browser`) with no access to app APIs, locked via `will-attach-webview`. Block `file://` and internal URLs. Deny permission requests (camera, mic, etc.) by default, with a prompt.
  - `setWindowOpenHandler`: external links open in the system browser. `will-navigate`: block navigation of app windows.
  - Strict Content-Security-Policy for the renderer. Ignore `VITE_DEV_SERVER_URL` in packaged builds.
  - CLI `browser eval` off by default. Enable per session with a confirm dialog showing the script.
  - Check: go through Electron's security checklist and list each item as pass or fail.

- [x] **A4. Screen model + shell integration** (before Phase B)
  - Main spawns PTYs when a surface is created (not the renderer on mount), so CLI-created panes accept input immediately.
  - Keep an accurate screen per terminal with `@xterm/headless` in main (later moves into the host). `read-screen`, replay on attach, prompt detection (B1), quick reply (E2) and search (E5) all use it.
  - Shell integration: inject OSC 133/633 prompt and command-finished markers (with exit codes) for pwsh, powershell, Git Bash and cmd where possible. Gives command start/end and real exit codes of agents run from the shell.
  - Cheaper foreground-process detection than a PowerShell process-tree poll every 4.5 s.
  - Tests: screen model with cursor movement, `\r`, the alternate screen; OSC 133 parsing; spawn before render.

- [ ] **Later (not scheduled): strict pipe ACL**
  - A native module (N-API) to create the named pipe with a DACL that allows only the current user's SID. Only if the default DACL + tokens prove insufficient.

---

## Phase B: Agent awareness (the core feature)

- [x] **B1. Pane states**
  - Four states per pane, each with its theme's state colour (tokens below): waiting (wait ●), running (run spinner), error (err ✕), idle (dim ○).
  - Shown on the pane title, sidebar card and tab, with a "N need you" count in the title bar.
  - Applies to agents as defined above.
  - Sources, in priority order:
    1. `unimux status waiting|running|done|error "<message>"` and `unimux notify` from inside a pane.
    2. OSC 9 / 99 / 777 notifications and BEL.
    3. Foreground process and shell integration: an agent process running = running; an agent exiting with a non-zero code (from OSC 133/633) = error, zero = idle.
    4. Output quiet for about 2 s after a burst = maybe waiting.
    5. Prompt patterns on the last screen lines (from the A4 screen model): `[y/n]`, `(y/N)`, "Apply this edit?", "❯ Yes", "Do you want to".
  - The detector is read-only and stores only the state label and a one-line message, never screen content.
  - Tests: each source on its own, and priority when sources disagree.
  - **UI for states.** These are additions, not a redesign. The current design, themes, layout, sidebar and settings keep working as they are, and nothing existing is removed.
    - **Theme tokens.** The state UI uses these tokens. Most map onto colours every theme already has, so existing themes need only three new values:

      | Token | Theme field | Clay value |
      | --- | --- | --- |
      | bg | `bgBase` | `#141413` |
      | side | `bgSidebar` | `#191917` |
      | surface | `bgSurface` | `#1F1E1C` |
      | rule | `border` | `#2B2A27` |
      | rule2 | `borderStrong` | `#393833` |
      | sel | `bgActive` | `#2A2420` |
      | fg | `textPrimary` | `#ECEAE2` |
      | dim | `textSecondary` | `#9C9A92` |
      | faint | `textMuted` | `#5E5D58` |
      | focus | `accent` | `#D97757` |
      | wait | `warning` | `#EBCB8B` |
      | run | `success` | `#8DB89A` |
      | err | `danger` | `#E86A9A` |
      | on | new: `onState` | `#141413` |
      | wait-tint | new: `waitTint` | `rgba(235,203,139,0.07)` |
      | wait-line | new: `waitLine` | `rgba(235,203,139,0.35)` |

      - Existing themes keep all their colours. Their three new values default to `onState` = their `bgBase`, and `waitTint` / `waitLine` = their `warning` at 7% / 35% opacity.
    - **Clay theme**, added as one more theme (not the default), with the values above. Colour carries state only. Its tokens also set the terminal background and foreground.
    - **Typography setting.** The current font stays the default option.
      - The new option uses JetBrains Mono, bundled with the app so it's always present, falling back to `ui-monospace, Consolas, monospace`, in weights 400, 600 and 700.
      - It sets the font for the whole app, terminal included, and the sizes of the app's own text: base 13px, line-height 1.6.
      - The terminal keeps its own size and line-height settings (`fontSize`, `lineHeight`), so `Ctrl+=` / `Ctrl+-` / `Ctrl+0` keep working, and terminals don't reflow when the option is picked.
      - Header: 13px, with "unimux" in weight 700, focus colour and letter-spacing 0.02em; the right side is 12px.
      - Status bar: 12px.
      - Sidebar section labels (AGENTS, KEYS): 11px, uppercase, letter-spacing 0.12em, dim.
      - Card title: 13px, weight 600. Card message: 12px, line-height 1.5. Card meta: 11.5px, dim.
      - Pane titles and tab labels: 12px.
      - Counts use tabular numbers.
    - **Header.**
      - Left: "unimux / <workspace name>".
      - Right: "N agents" in dim, and a "N need you" pill, shown only when N > 0. The pill has a wait-colour background, on-colour text, bold, fully rounded. Clicking it is B3.
    - **Bottom status bar.**
      - Full width, 32px tall, surface background, with a rule line on top.
      - Left: a mode block (focus background, on-colour text, bold), then the workspace name and "pane n of m" in dim.
      - Right: "1 waiting · 1 running · 1 error · 1 idle". Each number uses its state colour and the words are dim. Clicking a count is B3.
    - **Sidebar.** The current sidebar is kept with everything it has today; the AGENTS section and the KEYS section are added to it. It takes ideas from the terminal version but doesn't copy it.
      - Its width stays as today: 272px by default, resizable (180–520px), with the side background and a rule line on the right.
      - The workspace list stays as today, with an AGENTS section under the active workspace.
      - One card per agent, with padding 12px 14px, radius 10px and a 4px gap between rows:
        - Row 1: the name (weight 600), with the state glyph on the right (● wait, spinner run, ✕ err, ○ idle), or a small rounded count badge for unread alerts.
        - Row 2: a one-line status message (e.g. "Waiting on you: apply an edit to users.ts?"), truncated with an ellipsis.
        - Row 3 (meta, dim): agent · branch · time in state.
      - Card styles:
        - Waiting: wait-tint background and wait-line border.
        - Focused: sel background, focus border, and the name in the focus colour.
        - Idle: the whole card dim.
        - Error: an err badge.
      - At the bottom, a KEYS section with the 4 most useful shortcuts. It reads the live shortcut map, so rebinding a key updates it.
    - Tests:
      - Every theme provides every token in the table, existing themes with the derived defaults.
      - The typography option switches the font without changing the terminal's size or line height.
      - Header and status bar counts match the pane states.
      - The KEYS section follows rebinding.

- [x] **B2. Claude Code and Codex integration**
  - Settings button "Connect Claude Code": shows a diff, backs up `~/.claude/settings.json`, then adds hooks:
    - Notification → `unimux status waiting "<message>"`
    - Stop → `unimux status done`
    - UserPromptSubmit → `unimux status running`, so the state clears after you answer.
  - Hook commands call the CLI by **absolute path** (`unimux` is only on PATH inside panes), and do nothing when `UNIMUX_SOCKET` isn't set. Must work in whichever shell Claude Code uses for hooks on Windows.
  - Undo removes exactly what was added.
  - Same for Codex's notify setting.
  - Hooks do nothing outside Unimux.
  - Tests: install, uninstall, re-install without duplicates, existing user hooks preserved.

- [x] **B3. Getting your attention**
  - Waiting pane: wait-colour ring that pulses (static ring with reduced motion). Sidebar card badge with the message.
  - The waiting pulse (pane ring and sidebar card border) animates opacity only: 2.4s, ease-in-out, and static with reduced motion. The only other motion is the running spinner (transform only, static with reduced motion).
  - Jump to waiting: `Ctrl+Shift+J`, cycling oldest first. (`Ctrl+Shift+U` stays as jump to latest unread.)
  - Clicking the header's "N need you" pill does the same as `Ctrl+Shift+J`.
  - Clicking a count in the status bar (waiting, running, error, idle) moves focus to the next pane in that state, cycling oldest first, like `Ctrl+Shift+J` does for waiting panes.
  - Notification drawer (`Ctrl+Shift+I`): pane, message and time for each alert. Enter or click jumps to the pane. Mark read; clear all.
  - When the window isn't focused: Windows toast (clicking it focuses the pane) and taskbar flash (`BrowserWindow.flashFrame`). Optional sound.
  - Each alert type can be turned off in Settings. Do-not-disturb toggle.
  - Escalation: if an agent waits more than N minutes (default 5), notify again once.
  - Check: an E2E test where `unimux status waiting` from a pane triggers the ring, badge, drawer entry and taskbar flash.

- [x] **B4. Exited agents**
  - When a pane's process exits, keep the pane and its output.
  - Show a bar with the exit code and Restart, Resume (runs the agent's resume command, e.g. `claude --continue`) and Close buttons.

- [ ] **B5. Agent teams in panes** (**deferred**: dropped from Phase B by the user's decision; Claude Code's tmux teammate mode isn't documented for native Windows, so the shim would be guesswork)
  - **Check first.** Read Claude Code's agent-teams docs for the exact tmux commands, arguments, output formats and env vars it relies on, and confirm that Claude Code uses tmux teammate mode on native Windows at all. If it doesn't, stop and report before building anything. The implementation is our own, built from what the docs say.
  - **Launch.** `unimux claude-teams`, and a toggle in Settings, start Claude Code in the calling pane with `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` and teammate mode set to tmux, with a tmux shim first on `PATH` in that pane.
  - **The tmux shim** translates the tmux commands Claude Code uses into control-pipe calls: `split-window`, `send-keys`, `capture-pane`, `list-panes`, `kill-pane` and `display-message`.
    - It must be a real `tmux.exe`, not a `tmux.cmd` like `bin/unimux.cmd`: Node refuses to start `.cmd` and `.bat` files without a shell (the CVE-2024-27980 fix), so a `.cmd` shim fails if Claude Code starts `tmux` directly. Check how Claude Code starts tmux on win32 to confirm.
    - Each teammate opens as a native unimux pane in the lead's workspace. Teammate panes are tiled automatically and grouped under the lead pane.
  - **States.** Teammate panes get full agent states, badges and notifications (B1, B3).
  - **Permissions** (A2 model):
    - The lead pane gets a "spawn panes" permission for this session only. It ends when the lead's Claude Code exits or the pane closes.
    - Panes the lead spawned are its children. The lead may type into, read, list and close its children (`send-keys`, `capture-pane`, `list-panes`, `kill-pane`), and no other panes. This is narrower than "Allow Control of Other Panes".
    - `claude-teams` is a self command (it only affects the calling pane). It gives the lead the spawn permission when the Settings toggle is on; when it's off, the app asks first in a dialog (Deny as default), like `browser eval`.
  - **Other agents.** Add `unimux spawn [--workspace <name>] [--title <t>] -- <command>`, which starts any command in a new pane. It doesn't exist yet. Inside a teams session the lead may use it for its children; anywhere else it changes the layout, so a pane needs the user's grant ("Allow Control of Other Panes"). E10 uses this command instead of adding a separate `unimux run`.
  - Tests:
    - Each tmux command maps to the right control-pipe call and prints what Claude Code expects.
    - Teammates land in the lead's workspace, tiled.
    - The lead can send to, read and close its children, and is refused on every other pane.
    - The spawn permission ends with the session.
    - `spawn` without a teams session or a grant is refused.

---

## Phase C: Agents survive quitting

- [x] **C1. Background host**
  - Move PTY ownership out of the Electron main process into a separate Node process, `unimux-host`, started detached on first launch. It owns all PTYs, screen models, states, the session store and the control pipe.
  - In packaged builds the host runs on the Electron binary with `ELECTRON_RUN_AS_NODE=1` (`@lydell/node-pty` is N-API, so it works there).
  - The Electron app is a client: it attaches over the locked pipe using the A2 protocol, gets the layout and replay history, and streams output.
  - **Closing the window keeps Electron alive in the tray** (like Discord). The host exists so agents survive quitting, crashes and updates.
  - Tray icon showing "N running, M waiting", with Open and Quit.
  - **Quit asks**: "Keep N agents running in the background" or "Stop all". No prompt if nothing is running.
  - `docs/PROTOCOL.md` (from A2) is updated for host-specific messages, so another host could replace this one later.
  - Tests: quit the app mid-output and reattach, and the output is complete. A host crash shows a clear error and offers a restart.

- [x] **C2. Restore after reboot**
  - On host start with no live sessions, restore layout, folders, titles and scrollback from the session store.
  - Offer to relaunch each agent with its resume command. Never automatic.

---

## Phase D: Worktrees and fleet

- [x] **D1. New agent + worktree (`Ctrl+Shift+N`)**
  - Pick a repo, a branch name and an agent (Claude Code, Codex, shell).
  - Runs `git worktree add` under `<repo>/../<repo>-worktrees/<branch>`, **creates a new workspace** with its folder set to the worktree, and starts the agent there.
  - The sidebar groups workspaces by repo.
  - On close: keep or remove the worktree, with a warning if it's dirty or unpushed.

- [x] **D2. Fleet view (`Ctrl+Shift+A`)**
  - A grid of every agent across workspaces: state, last message, branch, dirty/ahead status and time in its current state.
  - Click to jump. Filter by state. Waiting agents sort first.

---

## Phase E: More features

- [x] **E0. Any agent CLI** (first item in Phase E)
  - Settings → Agents gets an editable agent list. Each entry: name, command (e.g. `gemini`, `codex`, `claude`, `aider`, `opencode`, `cursor-agent`, `qwen`), process names to detect (including the npm case where it runs as node.exe), resume command (optional), and an optional icon/colour.
  - Ship sensible defaults for Claude Code, Codex, Gemini CLI, Aider, OpenCode and GitHub Copilot CLI; "Add custom agent" for anything else.
  - The New agent dialog (Ctrl+Shift+N), the exit bar's Resume, pane state detection and the fleet view all use this list.
  - "Not installed" check: if the command isn't on PATH, show it dimmed with the install command, instead of failing in the pane.
  - Hooks: keep Claude Code and Codex hooks; for any agent with its own notification/hook system (check each one's current docs, e.g. Gemini CLI), add a Connect button the same way. Agents without hooks rely on OSC/BEL, process and prompt detection.
  - Today these are separate: `settings.agentProcessNames` (B1 detection), the resume commands in `src/shared/exitBar.ts` (B4), and D1's fixed Claude Code / Codex / Shell choice (`WORKTREE_AGENTS`). E0 replaces all three with the one list, and keeps existing users' `agentProcessNames` entries.

- [x] **E1. Review an agent's work**
  - Per-agent diff panel: `git diff` of its worktree against its base branch, with a file list and a side-by-side view.
  - Buttons: Commit (with a message box), Push, Open PR (via `gh` if installed), Discard (with confirmation).
  - Badge on the agent's card when its worktree has uncommitted changes.

- [x] **E2. Quick reply**
  - From the drawer or a toast, see the last lines of the waiting prompt and answer without switching panes.
  - Buttons for detected choices (Yes/No, numbered options), or a text box. Sends keystrokes to that pane.
  - Never answers automatically.

- [x] **E3. Workspace recipes**
  - Optional `unimux.json` in a repo describing panes, layout, commands, agents, environment variables and a browser URL.
  - "Open recipe" sets all of it up; "Save current as recipe" writes one.
  - Validate against a JSON schema and show errors clearly.

- [x] **E4. Dev server awareness**
  - Already exists: `:port` chips on the sidebar card that open a browser split.
  - Offer once per port to open it in a browser split.
  - Optional: reload the browser pane when the server restarts.

- [x] **E5. Search everywhere (`Ctrl+Shift+G`)**
  - Search every pane's scrollback (A4 screen models) across all workspaces. Results grouped by pane; Enter jumps to the line.

- [x] **E6. Smart links**
  - Already exists: clickable URLs, with a setting for the embedded or system browser.
  - Detect file paths with line numbers in output (`src/a.ts:42:7`). Ctrl+click opens them in VS Code (`code -g`) or the configured editor.
  - Pane context menu: Open folder in Explorer, Open in VS Code, Copy path.

- [x] **E7. Broadcast input**
  - Select several panes and type into all of them at once, with a clear banner while it's on and Esc to stop.
  - Never includes panes you didn't select.

- [x] **E8. Snippets**
  - Saved commands and prompts in the palette (e.g. "run tests", "review this diff").
  - Send to the focused pane or to every selected agent.
  - Variables such as `{branch}` and `{cwd}`.

- [x] **E9. Activity timeline**
  - Per agent: a list of state changes and notifications with times ("waiting 2m", "error: npm test failed").
  - Export as text.

- [x] **E10. Automation hooks**
  - Settings: run a command on events (agent waiting, done or error; port opened), with the event data as environment variables. Example: a webhook that sends a phone notification. Off by default, with a test button.
  - CLI additions (subject to A2 pane permissions):
    - `unimux spawn --workspace <name> -- <command>` (the command from B5)
    - `unimux wait --pane <id> --state waiting|done` (blocks until that state)
    - `unimux list --json`

- [x] **E11. Pane and workspace basics**
  - [x] Swap panes by dragging (exists).
  - [x] Colour-tag workspaces (exists).
  - [x] Rename panes (tabs can already be renamed), pin a pane, duplicate a pane (same folder and shell), move a pane to another workspace.
  - [x] Drag a file onto a pane to paste its quoted path (built with E13).
  - [x] Export a pane's scrollback to a `.txt` file.
  - [x] Keys: `Ctrl+Shift+W` close pane, `Alt+Shift+Arrows` resize pane, `Alt+1`–`9` jump to pane.

- [x] **E12. Accessibility**
  - Screen reader announcements for state changes ("api-refactor is waiting: apply edit?").
  - Full keyboard access to every panel and dialog.
  - Respect reduced motion.

- [x] **E13. File explorer (like VS Code)**
  - A collapsible Explorer panel showing the active workspace's folder as a tree: folders expand/collapse, files and folders with icons by type, gitignored files dimmed, git status colours (modified, added, untracked).
  - Toggle with a shortcut (`Ctrl+Shift+E`, see the table below) and a title-bar button; it can sit as a tab in the sidebar next to Workspaces, or as its own panel. Resizable.
  - Header buttons: New file, New folder, Refresh, Collapse all.
  - Right-click: Open in VS Code (or configured editor), Reveal in Explorer, Copy path, Copy relative path, Rename, Delete (to the Recycle Bin, with confirm), Open terminal here, Start agent here.
  - Click a file: opens it in the configured editor. Drag a file onto a pane: pastes its quoted path (the same drop handling as E11's "drag a file onto a pane"; build it once).
  - Live updates when files change (file watcher, debounced), works on large repos (lazy-load folders, skip node_modules contents until expanded).
  - Follows the workspace: switching workspace switches the tree.
  - The "configured editor" is the same setting as E6's (Ctrl+click on `file:line`).

- [x] **E14. Open and close folders (like VS Code)**
  - File menu / palette: Open Folder… (`Ctrl+O`), Open Recent (list of recent folders, pin and remove), Close Folder (closes that workspace, asks if agents are running), Add Folder to Workspace.
    - There is deliberately no application menu on Windows (its accelerators would fire for keys the app doesn't intercept; see CLAUDE.md), so "File menu" means a title-bar menu button plus the palette, not a native menu with accelerators.
    - `Ctrl+O` is free today and so reaches the shell (e.g. Bash's operate-and-get-next); like the other Ctrl bindings it's rebindable.
  - Opening a folder creates a workspace there (or switches to it if already open) with a shell in that folder.
  - "Open in unimux" option for Windows File Explorer's right-click menu (optional setting, per-user, removable).
  - Default folder for new workspaces in Settings (if not already done in A4's Folders item; merge with it rather than duplicating). A4 has no Folders item, so this one adds it.

---

## Phase F: Quality

Unit tests are written with each item above. This phase covers what's left:

- [ ] Playwright E2E tests for Electron covering every feature above.
- [ ] Fill any unit-test gaps: every CLI command, the session store (including a corrupt file), the browser bridge, shell profiles, recipes and hooks.
- [ ] WebGL: browsers cap WebGL contexts at about 16, and every workspace's terminals are mounted. Fall back to the DOM/canvas renderer beyond the cap (or for hidden workspaces); test with 24 panes.
- [ ] Clear error states with no crashes: shell fails to start, pipe drops, host missing, corrupt files.
- [ ] **Lines lost when resizing during fast output (known, partly fixed).** ConPTY keeps sending output laid out for the old size until it applies a resize, then repaints its viewport. The host now handles that (its screen model resizes where the repaint starts, and resizes go to ConPTY one at a time), so its copy stays complete at normal resize rates (`tests/conptyResizeRace.test.ts`). Two cases remain:
  - **Host, many resizes a second** (dragging a window edge during fast output: about 90 of 1500 lines lost at one resize every 25 ms in the test, 0 at every 120 ms). Under CPU load the same happens at 120 ms: with four copies of the test running at once, 4 of 12 lost 1-5 lines (anywhere in the stream); alone, 8 of 8 kept every line. So `npm test` runs that test on its own after the main suite (`vitest.race.config.ts`). When ConPTY applies a resize it may hold lines it hasn't sent yet; it then sends them only inside the repaint, with its viewport lower than the host's, so the repaint overwrites lines above it. Idle shrinks match xterm exactly. A fix needs the screen to line up with the repaint, e.g. by matching the repaint's rows against its own recent lines, or by throttling PTY resizes while output streams.
  - **Window only**: the renderer's xterm resizes at once, before ConPTY does, so a resize during fast output can drop a line from the live view (1 of 600 in one of two live runs at 120 ms). A reopen or reload replays the host's complete copy. A fix: resize the renderer's xterm where ConPTY's repaint starts too (the host could send the size it applied, in order with `pty.data`).
- [ ] **The installer can close a Unimux it isn't replacing.** electron-builder's app-running check looks for processes in the install folder, but when its Windows PowerShell probe fails (seen when started from PowerShell 7) it runs `taskkill /IM Unimux.exe`, which also ends a portable copy or another install, with its host and agents. A fix: our own `customCheckAppRunning` in `build/installer.nsh` that only matches the install folder.
- [ ] **Licence texts in the package.** The 0.9.0 files were built before `LICENSE` was added, and the licences of packages bundled by Vite (xterm.js, Zustand, the JetBrains Mono font) aren't shipped in full. Add `LICENSE` and a generated third-party notices file to the build.
- [ ] **The "host stopped" dialog once restarted the host without a click** (Phase C live test, then the window was hidden). Not reproduced in three more tries (window visible, window in the tray, a second crash right after a restart); each time the dialog waited. Restart is the default button, so a stray Enter or Space reaching the dialog picks it; that would not explain the hidden window. Consider no default button, or a delay before Enter counts.

---

## Phase G: Shipping

- [x] electron-builder: NSIS installer and portable zip for Windows x64, SHA-256 checksums, auto-update via GitHub Releases.
  - CLI wrappers (`bin/unimux.cmd`, `bin/unimux`) run `bin/unimux.js` with the bundled Electron binary and `ELECTRON_RUN_AS_NODE=1`, since end users may not have Node installed. `bin/` and node-pty are unpacked from the asar archive.
  - Built for v0.9.0, which is not released yet (done before Phase F, as the user asked): `build/icon.ico` for app, installer, taskbar and tray; dev runs use their own user data folder (`Unimux-dev`), host and pipe, so they run beside the installed app; agent hooks work without Node.js; updates download in the background and install only after "Restart and Update" (it stops the host); the uninstaller removes this install's hooks and Explorer entry; Electron fuses (SECURITY #19).
- [x] README: what it is, a GIF, install steps, keys, Claude Code connect steps, and security notes (unsigned build, SmartScreen warning).
- [ ] CHANGELOG and version tags.
  - The CHANGELOG is written. Open: tag `v0.9.0` and publish the GitHub release (done by the user; steps in `docs/RELEASING.md`).

---

## Keyboard shortcuts

The current bindings are kept as they are. New features get keys that don't clash with them. Everything becomes rebindable in Settings (A0), with clashes shown, and the shortcuts modal lists all of them.

Note: the current bindings take Ctrl+D, Ctrl+W, Ctrl+K, Ctrl+B, Ctrl+N, Ctrl+T, Ctrl+1–9 and Ctrl+Tab, so the shell never sees those keys (e.g. Ctrl+D as end-of-input). Rebind them to give them back to the terminal.

**Current (kept)**

| Keys | Action |
| --- | --- |
| `Ctrl+N` | New workspace |
| `Ctrl+1`–`9` | Switch to workspace 1–9 |
| `Ctrl+Shift+]` / `Ctrl+Shift+[` | Next / previous workspace |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+D` | Split right |
| `Ctrl+Shift+D` | Split down |
| `Ctrl+Shift+B` | Browser split |
| `Ctrl+T` | New terminal tab |
| `Ctrl+W` | Close tab (surface) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Alt+Arrows` | Move focus |
| `Ctrl+Shift+Z` | Zoom pane |
| `Ctrl+K` / `Ctrl+Shift+P` | Command palette |
| `Ctrl+Shift+F` | Find in terminal |
| `Ctrl+Shift+U` | Jump to latest unread |
| `Ctrl+Shift+I` | Notifications |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Font size up / down / reset |
| `Ctrl+,` | Settings |
| `Ctrl+/` | Keyboard shortcuts |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste (terminal) |

**New (for roadmap features)**

| Keys | Action | Item |
| --- | --- | --- |
| `Ctrl+Shift+J` | Jump to waiting agent (oldest first) | B3 |
| `Ctrl+Shift+N` | New agent + worktree | D1 |
| `Ctrl+Shift+A` | Fleet view | D2 |
| `Ctrl+Shift+G` | Search all panes | E5 |
| `Ctrl+Shift+E` | Toggle file explorer | E13 |
| `Ctrl+O` | Open folder | E14 |
| `Ctrl+Shift+W` | Close pane (all its tabs) | E11 |
| `Ctrl+Shift+K` | Clear scrollback (done) | A0 |
| `Alt+Shift+Arrows` | Resize pane | E11 |
| `Alt+1`–`9` | Jump to pane 1–9 in the workspace | E11 |
| `Esc` | Stop broadcast input (only while broadcast is on) | E7 |
| `F6` / `Shift+F6` | Next / previous region (title bar, sidebar, panes, status bar) | E12 |
