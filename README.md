# Unimux

A terminal and browser workspace multiplexer for Windows, built for running AI coding agents side by side.

![Unimux: an agent waits for an answer in one pane while a build runs in the other](docs/demo.gif)

> **Beta (0.9.0).** Windows 10/11 x64 only. The builds aren't code-signed yet, so SmartScreen warns on the first run (see [Install](#install)).

## What it is

- **Workspaces and split panes.** A vertical sidebar of workspaces (folder, git branch, dirty state, open ports). Each workspace has recursive splits; each pane holds terminal and browser tabs.
- **It knows what your agents are doing.** Claude Code, Codex, Gemini CLI, Aider, OpenCode and Copilot CLI are detected in any pane. Each pane shows whether its agent is running, waiting for you, done, or failed. A waiting pane pulses, the sidebar shows its question, and you get a toast when the window isn't focused. Ctrl+Shift+J jumps to the oldest waiting agent; Quick Reply answers a y/n or numbered prompt without switching panes.
- **Agents keep running when you close it.** Terminals live in a background host process. Closing the window keeps everything in the tray. Quitting asks whether to keep agents running. After a reboot the layout and scrollback come back, and each agent can be resumed.
- **Worktrees and a fleet view.** New Agent (Ctrl+Shift+N) creates a git worktree and a workspace for it and starts the agent there. The fleet view (Ctrl+Shift+A) lists every agent by state. The review panel shows an agent's diff, then commits, pushes, or opens a PR.
- **A CLI for agents and scripts.** Every pane has `unimux` on its PATH: `unimux notify`, `unimux status waiting "..."`, `unimux read-screen`, `unimux spawn -- npm test`, `unimux wait --state done`, `unimux browser open http://localhost:5173`, and more. A pane can only act on itself unless you grant it control.
- **Also:** an embedded browser for dev servers (offered when a server starts listening, reloaded when it restarts), a file explorer, search across all panes, broadcast input, snippets, recipes (`unimux.json` workspace layouts), automations, an activity timeline, themes, and rebindable keys.

## Install

1. Download `Unimux-Setup-0.9.0.exe` from the [latest release](https://github.com/Ronnit-Nath/unimux/releases/latest).
2. Run it. Windows SmartScreen says "Windows protected your PC" because the installer isn't signed: click **More info**, then **Run anyway**.
3. The installer is per-user (no admin rights). It installs to `%LOCALAPPDATA%\Programs\Unimux` by default (you can choose another folder) and adds Start menu and desktop shortcuts.

Check the download against `SHA256SUMS.txt` from the same release:

```powershell
Get-FileHash .\Unimux-Setup-0.9.0.exe   # compare with the line in SHA256SUMS.txt
```

**Portable:** `Unimux-0.9.0-win-x64.zip` runs from any folder (unzip, run `Unimux.exe`). It doesn't update itself.

**Updates:** the installed app checks GitHub Releases in the background and downloads new versions. When one is ready it asks first, because installing restarts Unimux and stops running agents (your layout and scrollback come back, and agents can be resumed). Choose **Restart and Update**, or **Later** and use the tray menu's "Restart to Update" when convenient.

**Uninstall:** Windows Settings → Apps → Installed apps → Unimux → Uninstall. This removes the app, its shortcuts, the agent hooks it added, and its Explorer menu entry. Your settings and sessions stay in `%APPDATA%\Unimux`; delete that folder too for a clean slate.

Node.js isn't needed: the `unimux` CLI runs on Unimux's own runtime.

## Connect Claude Code

Unimux sees an agent running in a pane without any setup. To also know *exactly* when Claude Code is waiting for you or has finished, connect its hooks:

1. Open **Settings** (Ctrl+,) → **Agents** → **Connect Claude Code**.
2. Unimux shows the change to `~/.claude/settings.json` as a diff. Confirm, and it backs up the file and adds three hooks:
   - `Notification` → the pane turns *waiting*, with Claude's question
   - `UserPromptSubmit` → *running*
   - `Stop` → *done*
3. Start `claude` in any Unimux pane.

The hooks call the `unimux` CLI by absolute path, never print anything, and do nothing outside Unimux. **Disconnect** removes exactly what was added. Codex (`notify` in `~/.codex/config.toml`), Gemini CLI and Copilot CLI connect the same way. Any other tool can report with `unimux status waiting "Need input"` / `unimux status done`.

## Keys

Every key can be changed in Settings → Keyboard Shortcuts (Ctrl+/ lists them all). Note that the defaults take Ctrl+D, Ctrl+W, Ctrl+K, Ctrl+B, Ctrl+N, Ctrl+T, Ctrl+1–9 and Ctrl+Tab from the shell; rebind them to give them back.

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+P` / `Ctrl+K` | Command palette |
| `Ctrl+Shift+J` | Jump to waiting agent (oldest first) |
| `Ctrl+Shift+A` | Fleet view |
| `Ctrl+Shift+N` | New agent + worktree |
| `Ctrl+N` / `Ctrl+O` | New workspace / Open folder |
| `Ctrl+1`–`9`, `Ctrl+Shift+]` / `[` | Switch workspace |
| `Ctrl+D` / `Ctrl+Shift+D` | Split right / down |
| `Ctrl+Shift+B` | Browser split |
| `Ctrl+T` / `Ctrl+W` | New tab / close tab |
| `Ctrl+Shift+W` | Close pane |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Alt+Arrows` / `Alt+1`–`9` | Move focus / go to pane |
| `Alt+Shift+Arrows` | Resize pane |
| `Ctrl+Shift+Z` | Zoom pane |
| `Ctrl+Shift+G` | Search all panes |
| `Ctrl+Shift+F` | Find in terminal |
| `Ctrl+Shift+E` | File explorer |
| `Ctrl+Shift+I` / `Ctrl+Shift+U` | Notifications / latest unread |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste in a terminal |
| `Ctrl+Shift+K` | Clear scrollback |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+,` | Settings |
| `F6` / `Shift+F6` | Next / previous region |

## CLI

Inside a pane, `unimux` is on the PATH and acts on that pane by default:

```bash
unimux notify "Build complete"
unimux status waiting "Approve the migration?"
unimux read-screen --lines 40
unimux spawn -- npm run dev          # a new split running a command (needs the pane's control grant)
unimux wait --state done --timeout 600
unimux browser open http://localhost:5173
unimux --help
```

Outside Unimux (any terminal), the installed CLI is at `%LOCALAPPDATA%\Programs\Unimux\resources\app.asar.unpacked\bin\unimux.cmd` and talks to the running app. The protocol is in [docs/PROTOCOL.md](docs/PROTOCOL.md); recipes in [docs/RECIPES.md](docs/RECIPES.md).

## Security notes

- **Unsigned build.** Neither the installer nor `Unimux.exe` is code-signed yet, hence the SmartScreen warning. Verify downloads with `SHA256SUMS.txt`. Updates are checked against the hash in the release's `latest.yml`, so they're only as trustworthy as the GitHub account that publishes them.
- **Pane permissions.** Each pane gets its own token. By default a pane (and the agent in it) can only report about, read and type into itself. Controlling other panes, the layout or browser panes needs a grant you give per pane (an amber shield on the tab). `unimux browser eval` asks every time unless you allow it for the session.
- **Same-user limits.** The app's own credential is in `%APPDATA%\Unimux\control.json`, readable by programs running as you. Pane tokens limit well-behaved agents and mistakes, not hostile code running as your user.
- **Scrollback on disk.** Terminal output is saved to `%APPDATA%\Unimux\scrollback` so it survives a restart, and may contain secrets that were on screen. Turn off Settings → "Restore Scrollback after Restart" to stop that and delete the files.
- **Hooks.** Connecting an agent edits its config file (after showing you the diff, with a backup). The uninstaller removes those hooks again.

More detail: [docs/SECURITY.md](docs/SECURITY.md).

## Building from source

```bash
npm install
npm start          # build and run (dev data folder: %APPDATA%\Unimux-dev)
npm test           # unit and integration tests
npm run typecheck
npm run dist       # release/: installer, zip, latest.yml, SHA256SUMS.txt (never publishes)
```

A dev run keeps its own data folder, background host and pipe, so it runs beside an installed Unimux. See [CLAUDE.md](CLAUDE.md) for the architecture and [ROADMAP.md](ROADMAP.md) for what's next.

## Releasing

1. Bump `version` in `package.json`, add a section to `CHANGELOG.md`, commit.
2. `npm run dist`.
3. Tag and push: `git tag v<version> && git push origin v<version>`.
4. On GitHub: **Releases → Draft a new release**, choose the tag, title `Unimux <version>`, paste the changelog section, and attach from `release/`: `Unimux-Setup-<version>.exe`, `Unimux-Setup-<version>.exe.blockmap`, `latest.yml`, `Unimux-<version>-win-x64.zip`, `SHA256SUMS.txt`.
5. Publish it as a normal release (not a pre-release): the updater only looks at the latest normal release. The repository must be public for downloads and updates to work.
