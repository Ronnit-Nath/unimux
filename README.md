<div align="center">

<img src="build/icon.png" width="120" height="120" alt="Unimux icon">

<h1>Unimux</h1>

<p><strong>A Windows terminal workspace that shows which of your AI coding agents needs you.</strong></p>

<p>
<a href="https://github.com/Ronnit-Nath/unimux/releases/latest"><img src="https://img.shields.io/github/v/release/Ronnit-Nath/unimux?label=release" alt="Latest release"></a>
<a href="https://github.com/Ronnit-Nath/unimux/releases"><img src="https://img.shields.io/github/downloads/Ronnit-Nath/unimux/total?label=downloads" alt="Downloads"></a>
<a href="#install"><img src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20x64-0078D4" alt="Platform: Windows 10 and 11, x64"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue" alt="License: GPL-3.0-or-later"></a>
<a href="https://www.electronjs.org"><img src="https://img.shields.io/badge/built%20with-Electron-47848F?logo=electron&logoColor=white" alt="Built with Electron"></a>
</p>

<p>
<a href="https://github.com/Ronnit-Nath/unimux/releases/latest">Download</a> ·
<a href="#features">Features</a> ·
<a href="#keyboard-shortcuts">Shortcuts</a> ·
<a href="#documentation">Docs</a>
</p>

<img src="docs/demo.gif" alt="An agent waits for an answer in one pane while a build runs in the other">

</div>

> [!NOTE]
> Unimux is in beta. It runs on Windows 10 and 11 (x64) only, and the builds aren't code-signed yet, so SmartScreen warns on the first run. See [Install](#install).

## Why Unimux

Run three or four coding agents at once and most of your time goes on checking terminals: one finished ten minutes ago, another has been waiting on a yes/no question since. Unimux tracks the state of every agent, marks the ones waiting for you, and takes you to the oldest with one key. The terminals live in a background process, so agents keep working when you close the window.

## Features

### Agent awareness

- Each agent's pane shows whether it's running, waiting, idle or in error, on the pane, its tab and the sidebar.
- A waiting pane pulses. When the Unimux window isn't focused you also get a toast and a taskbar flash, with an optional sound, a reminder if you don't respond, and do-not-disturb.
- `Ctrl+Shift+J` jumps to the agent that has waited longest.
- Closing the window leaves everything running in the tray. Quitting asks whether to keep agents running or stop them all.
- After a reboot, the layout and scrollback come back and each agent that was running can be resumed with a click.
- The activity timeline lists a pane's state changes and notifications, with how long each state lasted.

### Panes and workspaces

- A vertical sidebar of workspaces, each with its folder, git branch and listening ports.
- Splits in any direction. Each pane holds terminal and browser tabs.
- Panes can be renamed, pinned, duplicated, zoomed, resized from the keyboard, and moved to another workspace.
- PowerShell 7, Windows PowerShell, Git Bash, Command Prompt and WSL profiles, offered when installed.
- Broadcast input types into several chosen panes at once.

### Worktrees and fleet

- **New Agent + Worktree** (`Ctrl+Shift+N`) creates a git worktree on its own branch, opens a workspace for it and starts the agent there.
- Closing a worktree workspace asks whether to keep or remove the worktree. It warns about uncommitted and unpushed work, and never deletes the branch.
- **Fleet view** (`Ctrl+Shift+A`) lists every agent across all workspaces: waiting first, then errors, running and idle.

### Review and quick reply

- The review panel shows a workspace's changes side by side, then commits, pushes, opens a pull request (with the [GitHub CLI](https://cli.github.com)) or discards them.
- Quick Reply answers a waiting agent from its notification, without switching panes. Yes/no and numbered prompts get buttons, and anything else can be typed.

### Explorer and folders

- Open Folder, Open Recent, and an optional "Open in Unimux" entry in Windows Explorer's right-click menu.
- A file explorer with git status, live updates, create, rename and move to Recycle Bin.
- Drop a file on a terminal to paste its path, quoted for that shell.
- `Ctrl+click` a path such as `src/app.ts:42` in terminal output to open it in your editor.

### Browser panes

- Web pages sit in a split or tab beside your terminals.
- When a dev server starts listening, Unimux offers to open it. When the server restarts, the page reloads.
- The CLI can navigate pages, read them and, after you confirm, run scripts in them.

### Search

- `Ctrl+Shift+G` searches the output of every terminal, with case and regex options, and jumps to the matching line.
- `Ctrl+Shift+F` searches the current terminal.

### Recipes

- A `unimux.json` file in a repo describes a workspace: layout, commands, agents, environment variables and browser pages.
- Unimux shows what a recipe will run and waits for you to click **Open**. You can also save the current workspace as a recipe. See [docs/RECIPES.md](docs/RECIPES.md).

### Snippets

- Saved commands and prompts, run from the command palette into the focused pane or every broadcast pane.
- `{branch}`, `{cwd}`, `{folder}` and `{workspace}` are filled in for each pane.

### Automation

- Run your own command when an agent starts waiting, finishes or hits an error, or when a dev server opens a port. None are set up by default.
- The `unimux` CLI lets scripts and agents start panes, wait for a state, read output and send input. See the [CLI reference](#cli-reference).

### Accessibility

- Agent state changes are announced to screen readers.
- `F6` moves between the title bar, sidebar, panes and status bar. Menus, tabs and dialogs work from the keyboard.
- Reduced motion follows the Windows setting or can be forced on.

## Supported agents

| Agent | Command | Hooks | What the hooks report |
| --- | --- | --- | --- |
| Claude Code | `claude` | Yes | running, waiting, done |
| Codex | `codex` | Yes | done |
| Gemini CLI | `gemini` | Yes | running, waiting, done |
| GitHub Copilot CLI | `copilot` | Yes | running, waiting, done |
| Aider | `aider` | No | |
| OpenCode | `opencode` | No | |
| Custom | any command | No | |

Hooks are optional. Without them, Unimux works out the state from the running process, terminal notifications, pauses in output and common prompt patterns. Hooks make it exact, because the agent reports its own state.

Add a custom agent in **Settings → Agents**. Any tool can also report its own state with [`unimux status`](#cli-reference).

## Install

1. Download `Unimux-Setup-0.9.0.exe` from the [latest release](https://github.com/Ronnit-Nath/unimux/releases/latest).
2. Check the download (below).
3. Run it. The installer isn't signed, so SmartScreen shows "Windows protected your PC". Click **More info → Run anyway**.

It installs for your user only, without admin rights, to `%LOCALAPPDATA%\Programs\Unimux` unless you choose another folder. Node.js isn't needed.

**Check the download.** Save `SHA256SUMS.txt` from the same release next to the installer, then run this in PowerShell. It must print `True`:

```powershell
$file = 'Unimux-Setup-0.9.0.exe'
$expected = (Select-String -Path SHA256SUMS.txt -SimpleMatch $file).Line.Split(' ')[0]
(Get-FileHash $file).Hash -eq $expected
```

**Portable zip.** Unzip `Unimux-0.9.0-win-x64.zip` anywhere and run `Unimux.exe`. It doesn't update itself, and it keeps its data in the same `%APPDATA%\Unimux` folder as the installed app.

**Updates.** The installed app downloads new versions in the background and asks before installing, because an update stops running agents. Your layout and scrollback come back, and agents can be resumed.

**Uninstall.** Use Windows Settings → Apps → Installed apps. This also removes the agent hooks and Explorer entry that Unimux added. Your settings and sessions stay in `%APPDATA%\Unimux` until you delete that folder.

## Quick start

1. Press `Ctrl+O` and choose a project folder.
2. Start an agent in the terminal, for example `claude`.
3. Press `Ctrl+D` to split the pane, and start another agent or your dev server.
4. Switch to something else. Unimux alerts you when an agent needs an answer.
5. Press `Ctrl+Shift+J` to go to the agent that has waited longest.

`Ctrl+Shift+P` opens the command palette, which lists most other actions.

## Connect your agents

1. Open **Settings** (`Ctrl+,`) and find **Agents**.
2. Click **Connect** for Claude Code, Codex, Gemini CLI or Copilot CLI.
3. Unimux shows the exact change to the agent's config file as a diff. Confirm it. An existing file is backed up first.
4. Restart the agent if it was already running.

| Agent | File changed | What is added |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `Notification`, `UserPromptSubmit` and `Stop` hooks |
| Codex | `~/.codex/config.toml` | One `notify` line. If you already have your own, Unimux leaves it alone and can't connect. |
| Gemini CLI | `~/.gemini/settings.json` | `BeforeAgent`, `AfterAgent` and `Notification` hooks |
| Copilot CLI | `~/.copilot/hooks/unimux.json` | Its own file with three hooks |

The hooks do nothing outside Unimux. **Disconnect** removes only what was added.

## Keyboard shortcuts

These are the defaults. Change any of them in **Settings → Keyboard Shortcuts**. `Ctrl+/` shows the current list.

> [!IMPORTANT]
> The defaults take `Ctrl+D`, `Ctrl+W`, `Ctrl+K`, `Ctrl+B`, `Ctrl+N`, `Ctrl+T`, `Ctrl+O`, `Ctrl+1`–`9` and `Ctrl+Tab` from the shell. Rebind them to give them back.

| General | |
| --- | --- |
| `Ctrl+Shift+P` or `Ctrl+K` | Command palette |
| `Ctrl+Shift+J` | Jump to waiting agent |
| `Ctrl+Shift+A` | Fleet view |
| `Ctrl+Shift+I` | Notification center |
| `Ctrl+Shift+U` | Jump to latest unread |
| `Ctrl+Shift+G` | Search all panes |
| `Ctrl+Shift+E` | File explorer |
| `Ctrl+B` | Toggle sidebar |
| `Ctrl+,` | Settings |
| `Ctrl+/` | Keyboard shortcuts |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Font size up / down / reset |
| `F6` / `Shift+F6` | Next / previous region of the window |

| Workspaces | |
| --- | --- |
| `Ctrl+N` | New workspace |
| `Ctrl+Shift+N` | New agent + worktree |
| `Ctrl+O` | Open folder |
| `Ctrl+Shift+]` / `Ctrl+Shift+[` | Next / previous workspace |
| `Ctrl+1`–`9` | Switch to workspace 1–9 |

| Panes and tabs | |
| --- | --- |
| `Ctrl+D` / `Ctrl+Shift+D` | Split right / down |
| `Ctrl+Shift+B` | Browser split |
| `Ctrl+T` / `Ctrl+W` | New terminal tab / close tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+Shift+W` | Close pane and all its tabs |
| `Ctrl+Shift+Z` | Zoom or restore pane |
| `Alt+Arrow` | Focus the pane in that direction |
| `Alt+1`–`9` | Go to pane 1–9 |
| `Alt+Shift+Arrow` | Resize pane |

| Terminal | |
| --- | --- |
| `Ctrl+Shift+F` | Find in terminal |
| `Ctrl+Shift+K` | Clear scrollback |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy selection / paste |
| `Esc` | Stop broadcast input (only while it's on) |

## CLI reference

`unimux` is on the PATH in every Unimux terminal except WSL, and acts on the pane it runs in. To act on something else, add `--surface`, `--pane` or `--workspace`. A *surface* is one tab, and `unimux list` shows the ids. Add `--json` for raw JSON, and run `unimux --help` for every option.

**Permissions.** Commands marked ● work in any pane, on that pane itself. Everything else, including using a ● command on another pane, needs you to right-click the terminal and choose **Allow Control of Other Panes**.

**Report state**

| Command | | Example |
| --- | --- | --- |
| `status` | ● | `unimux status waiting "Approve the migration?"` |
| `notify` | ● | `unimux notify --title "Build" --body "Finished" --level success` |
| `set-status` | ● | `unimux set-status tests "42 passed"` |
| `clear-status` | ● | `unimux clear-status tests` |
| `set-progress` | ● | `unimux set-progress 0.4 --label "Building"` |
| `clear-progress` | ● | `unimux clear-progress` |
| `log` | ● | `unimux log --level warn "Retrying the upload"` |
| `clear-log` | ● | `unimux clear-log` |
| `list-notifications` | | `unimux list-notifications --unread` |
| `clear-notifications` | | `unimux clear-notifications` |

`status` takes `waiting`, `running`, `done` or `error`.

**Terminals and automation**

| Command | | Example |
| --- | --- | --- |
| `read-screen` | ● | `unimux read-screen --lines 40` |
| `send` | ● | `unimux send --surface <id> --enter "npm test"` |
| `send-key` | ● | `unimux send-key --surface <id> ctrl-c` |
| `wait` | ● | `unimux wait --surface <id> --state done --timeout 600` |
| `spawn` | | `unimux spawn --title tests -- npm test` |
| `list` | | `unimux list` |

**Workspaces and panes**

| Command | | Example |
| --- | --- | --- |
| `ping` | ● | `unimux ping` |
| `identify` | ● | `unimux identify` |
| `tree` | | `unimux tree` |
| `list-workspaces` | | `unimux list-workspaces` |
| `new-workspace` | | `unimux new-workspace --title api --cwd D:\code\api` |
| `select-workspace` | | `unimux select-workspace api` |
| `rename-workspace` | | `unimux rename-workspace "API server"` |
| `close-workspace` | | `unimux close-workspace --workspace api` |
| `list-panes` | | `unimux list-panes --workspace api` |
| `list-pane-surfaces` | | `unimux list-pane-surfaces --pane <id>` |
| `new-split` | | `unimux new-split down` |
| `new-surface` | | `unimux new-surface --type terminal` |
| `select-surface` | | `unimux select-surface <id>` |
| `focus-pane` | | `unimux focus-pane --direction left` |
| `toggle-zoom` | | `unimux toggle-zoom` |
| `close-surface` | | `unimux close-surface --surface <id>` |
| `close-pane` | | `unimux close-pane --pane <id>` |

**Browser**

| Command | Example |
| --- | --- |
| `open-url` | `unimux open-url http://localhost:5173` |
| `browser open` | `unimux browser open http://localhost:5173` |
| `browser navigate` | `unimux browser navigate http://localhost:5173/login` |
| `browser back`, `forward`, `reload` | `unimux browser reload` |
| `browser url` | `unimux browser url` |
| `browser snapshot` | `unimux browser snapshot` |
| `browser eval` | `unimux browser eval "document.title"` |

`open-url` reuses the workspace's browser pane, and `browser open` always opens a new split. `browser eval` asks you before it runs.

**Agent hooks.** `unimux hook <agent> <event>` is what connected agents call, for example `unimux hook claude stop`. You don't need to run it yourself.

**Outside Unimux.** From any other terminal, the installed CLI controls the running app with full rights:

```powershell
& "$env:LOCALAPPDATA\Programs\Unimux\resources\app.asar.unpacked\bin\unimux.cmd" list-workspaces
```

## Configuration and data

Everything is set in **Settings** (`Ctrl+,`): theme, fonts, default shell, alerts, folders, editor, agents, snippets, automations and shortcuts.

Unimux keeps its data in `%APPDATA%\Unimux`:

| File | Contents |
| --- | --- |
| `settings.json` | Your settings |
| `session.json` | Workspaces, layout, tabs and each agent's last state |
| `recent-folders.json` | The Open Recent list |
| `scrollback\` | Saved terminal output, restored after a restart |
| `control.json` | The running app's pipe name and token, for the CLI outside Unimux |
| `host.log`, `main.log` | Logs of the background host and the app |

The other files and folders there are Chromium's own, including cookies and logins from browser panes. A build run from source uses `%APPDATA%\Unimux-dev` instead.

## Security and privacy

- **No telemetry.** Unimux has no analytics, crash reporting or account. The installed app contacts GitHub to check for updates. Other traffic comes from the browser panes you open (searches typed in the address bar go to DuckDuckGo) and from the programs you run.
- **Per-pane tokens.** Each terminal gets its own token. An agent can report on, read and type into its own pane only, until you allow it to control others. Such a pane shows an amber shield on its tab, and you can revoke it at any time.
- **What the detector stores.** Unimux reads the last lines of an agent's screen to recognise prompts, but doesn't store them as part of the state. It keeps a state, a time, the agent's name and a message of up to 160 characters. That message is either a fixed label or text the agent sent itself, such as Claude Code's notification or the first line of Codex's reply.
- **Scrollback is saved to disk.** It can contain anything your terminals showed, including secrets. Turn off **Restore Scrollback after Restart** in Settings to stop this and delete the saved files.
- **Unsigned build.** Windows can't verify who published Unimux, so check the [checksum](#install). Updates are checked against the hash published with the release, so they're as trustworthy as the GitHub account that publishes them.
- **Limits.** Programs running as your Windows user can read `control.json` and control Unimux. Pane tokens guard against mistakes and overreach by agents, not against malware.

The full review is in [docs/SECURITY.md](docs/SECURITY.md).

## Architecture

```mermaid
flowchart LR
    subgraph app["Unimux window (Electron)"]
        ui["Interface<br/>React and xterm.js"]
        main["Main process<br/>tray, shortcuts, notifications"]
        ui <-->|validated IPC| main
    end
    subgraph background["Background host (keeps running without the window)"]
        pipe["Control pipe<br/>named pipe with tokens"]
        host["Host<br/>layout, agent states, scrollback"]
        pipe <--> host
    end
    pty["ConPTY<br/>one per terminal"]
    shells["Shells and agents"]
    cli["unimux CLI<br/>scripts and agent hooks"]
    main <-->|app token| pipe
    cli -->|pane token| pipe
    host <--> pty
    pty <--> shells
    shells -.->|run| cli
```

The background host owns all state and every terminal. The window is a client that can close, crash or restart without stopping your agents. The window and the CLI speak the same [versioned protocol](docs/PROTOCOL.md).

## Troubleshooting and FAQ

**Unimux asks to restart the background host. What happens if I do?**
The host is still running code from before an update. Restarting it stops the running shells and agents, then brings back the layout and scrollback with a **Resume** button for each agent. You can choose **Later**, but newer features won't work until it restarts.

**SmartScreen blocks the installer.**
The build isn't code-signed. [Check the checksum](#install), then click **More info → Run anyway**.

**My agent isn't detected.**
- Check that its process name is listed in **Settings → Agents**.
- Agents installed with npm run as `node.exe`. Unimux recognises them in PowerShell through its shell integration, which applies to terminals opened while **Shell Integration** is on.
- In Git Bash and Command Prompt, [connect the agent's hooks](#connect-your-agents) instead.
- For anything else, have it call `unimux status`.

**The installer closed Unimux and my agents.**
The installer has to close the copy it replaces, including the background host. In some cases, such as when it's started from PowerShell 7, it closes every running `Unimux.exe`, including a portable copy. Let your agents finish before you run it, and start it from File Explorer.

**A command I just installed isn't found.**
Open a new terminal tab. New terminals pick up the current Windows PATH.

**Where do I report a problem?**
Open an [issue](https://github.com/Ronnit-Nath/unimux/issues) with your Windows version and any relevant lines from `host.log` and `main.log`. Read them first, because they can contain folder names and the output of your automations.

## Roadmap

[ROADMAP.md](ROADMAP.md) lists what's done and what's next. The main open items are end-to-end tests, better handling of many terminals at once, and lines lost when resizing during fast output. Released changes are in [CHANGELOG.md](CHANGELOG.md).

## Documentation

- [Control protocol](docs/PROTOCOL.md): the pipe, tokens and messages
- [Recipes](docs/RECIPES.md) and their [JSON schema](docs/unimux.schema.json)
- [Security](docs/SECURITY.md): the Electron checklist, protections and known limits
- [Releasing](docs/RELEASING.md): how a version is built and published

## Building from source

You need Windows 10 or 11 (x64), [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 24 or later.

```powershell
git clone https://github.com/Ronnit-Nath/unimux.git
cd unimux
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Type-checks the app and the interface |
| `npm test` | Runs the unit and integration tests |
| `npm run dist:dir` | Builds the unpacked app in `release\win-unpacked` |
| `npm run dist` | Builds the installer, zip and checksums in `release\` |

A source build has its own data folder and background host, so it runs beside an installed Unimux.

## Contributing

Bug reports and pull requests are welcome. For anything larger than a fix, open an issue first so we can agree on the approach.

- [CLAUDE.md](CLAUDE.md) explains the architecture and the pitfalls in detail. It's written for coding agents and is just as useful to people.
- Add tests with each change, and run `npm run typecheck` and `npm test` before you open a pull request.
- Contributions are accepted under the project's licence.

## License

Copyright (C) 2026 Ronnit Nath

Unimux is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It comes with no warranty. See [LICENSE](LICENSE) for the full text.

Third-party components keep their own licences. Their texts come with every copy, next to `Unimux.exe`, in `THIRD-PARTY-NOTICES.txt` and `LICENSES.chromium.html`.

## Acknowledgements

- [cmux](https://github.com/manaflow-ai/cmux), the macOS terminal that inspired Unimux. Unimux is a separate project and isn't affiliated with it.
- [xterm.js](https://github.com/xtermjs/xterm.js) for terminal rendering, and [node-pty](https://github.com/microsoft/node-pty) in [lydell's prebuilt packaging](https://github.com/lydell/node-pty) for ConPTY.
- [Electron](https://www.electronjs.org), [electron-builder](https://github.com/electron-userland/electron-builder), [React](https://react.dev), [Zustand](https://github.com/pmndrs/zustand), [Lucide](https://lucide.dev) icons and the [JetBrains Mono](https://www.jetbrains.com/lp/mono/) font.
