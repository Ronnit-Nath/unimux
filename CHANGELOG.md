# Changelog

All notable changes to Unimux. Versions follow [Semantic Versioning](https://semver.org/); until 1.0 the app is a beta and minor versions may change behaviour.

## [0.9.0] - 2026-12-08 (beta)

The first release: a Windows installer and portable zip. Unimux is free software under the GNU General Public License, version 3 or later. The licence and the notices of the components it ships are in `LICENSE.txt` and `THIRD-PARTY-NOTICES.txt` next to `Unimux.exe`.

### Install and updates
- NSIS installer (per-user, no admin rights, folder can be changed) and a portable x64 zip, with `SHA256SUMS.txt`. Not code-signed yet: SmartScreen warns on first run.
- Updates from GitHub Releases for installed copies: downloaded in the background, installed only after you click "Restart and Update" (it stops the background host first; layout and scrollback come back).
- The `unimux` CLI and agent hooks run on Unimux's own runtime, so Node.js isn't needed.
- The uninstaller removes the agent hooks and the Explorer "Open in Unimux" entry it added, and keeps your settings and sessions.
- A dev checkout (`npm start`) uses its own data folder, background host and pipe, so it runs beside the installed app.

### Agents
- Pane states for every agent (running, waiting, done, error), detected for Claude Code, Codex, Gemini CLI, Aider, OpenCode and Copilot CLI, or reported with `unimux status`. The agent list is editable.
- One-click hooks for Claude Code, Codex, Gemini CLI and Copilot CLI, shown as a diff, backed up, and removable.
- Attention: a pulsing waiting pane, sidebar badges, toasts, taskbar flash and sound when the window isn't focused, do-not-disturb, Jump to Waiting (Ctrl+Shift+J), Quick Reply for y/n and numbered prompts.
- Background host: agents keep running when the window closes or the app quits ("Keep N agents running"), with a tray icon showing what's running and waiting. Restore after reboot: layout, scrollback, and an offer to resume each agent.
- New Agent + Worktree (Ctrl+Shift+N), fleet view (Ctrl+Shift+A), review panel (diff, commit, push, open PR), activity timeline, automations on state changes.

### Workspaces and terminals
- Workspaces with recursive splits, terminal and browser tabs, pane titles, pinning, duplicate, move and resize from the keyboard.
- Open Folder / Open Recent, an Explorer "Open in Unimux" entry, a file explorer with git status, drag and drop of paths, Ctrl+click file links into your editor.
- Search across all panes (Ctrl+Shift+G), broadcast input, snippets, recipes (`unimux.json` layouts), dev-server detection with browser reload.
- Shell integration for PowerShell, Git Bash and cmd; ConPTY resize handling; bracketed paste.
- New shells get the PATH saved in Windows (user and system), so a CLI installed while Unimux runs is found, and so is everything else when Unimux was started from an Explorer with a broken PATH.
- Rebindable keys, themes, screen reader announcements, keyboard navigation and reduced motion.

### CLI and security
- Versioned control protocol (`docs/PROTOCOL.md`) on a random per-run pipe with tokens. Panes act only on themselves unless you grant control.
- `unimux spawn`, `wait`, `list`, `read-screen`, `notify`, `status`, `browser ...` and more.
- Electron hardening (sandbox, CSP, IPC validation, webview lockdown) and fuses in packaged builds (`docs/SECURITY.md`).

### Known limits
- Windows 10/11 x64 only.
- Many resizes a second during fast output can lose a line in a terminal's history (ROADMAP Phase F).
- End-to-end UI tests and the WebGL context cap with many panes are still to come (Phase F).

[0.9.0]: https://github.com/Ronnit-Nath/unimux/releases/tag/v0.9.0
