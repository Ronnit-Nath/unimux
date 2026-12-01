# Unimux

A **cmux-inspired** terminal and browser workspace multiplexer built for developers and AI coding agents.

## Features

- **Vertical Workspace Sidebar**: Rich workspace cards showing title, accent stripe, working directory, git branch & dirty/ahead/behind status, listening TCP ports (click any `:port` chip to open it in an embedded browser pane), active child process, agent status pills, progress bars, logs, and unread notification badges/rings.
- **Recursive Split Panes & Multi-Surface Tabs**: Split any pane arbitrarily (`left`, `right`, `up`, `down`), drag splitters to resize (double-click to equalize), drag pane headers to swap panes, zoom/maximize any pane (`Ctrl+Shift+Z`), and host multiple Terminal or Browser tabs per pane.
- **Real ConPTY Terminal Emulation**: Powered by `@lydell/node-pty` and `@xterm/xterm` (with WebGL acceleration, search bar `Ctrl+Shift+F`, clickable URLs, Unicode 11, smart `Ctrl+C`/`Ctrl+V`, and persistent terminal instances across layout splits).
- **Embedded Scriptable Browser Panes**: Real Chromium `<webview>` panes right alongside your terminals with URL bar, back/forward/reload, DevTools toggle, and CLI automation (`unimux browser open|navigate|snapshot|eval`).
- **CLI & Named Pipe / Socket Control (`unimux` & `cmux`)**: Every terminal pane automatically receives `UNIMUX_SOCKET`, `UNIMUX_WORKSPACE_ID`, `UNIMUX_PANE_ID`, `UNIMUX_SURFACE_ID` (and `CMUX_*` aliases) with `bin/` on `PATH`.
- **Notifications & OSC Support**: Supports OSC 0/2 (title), OSC 7 & Windows Terminal OSC 9;9 (CWD), OSC 9;4 (progress), OSC 9/99/777 (notifications), BEL alerts, OS desktop notifications, Notification Center (`Ctrl+Shift+I`), and Jump-to-Latest-Unread (`Ctrl+Shift+U`).
- **Themes, Command Palette & Session Persistence**: 6 built-in themes (Ghostty Dark, Tokyo Night, Catppuccin Mocha, Nord, Gruvbox Dark, Catppuccin Latte), fuzzy Command Palette (`Ctrl+Shift+P`), and automatic session restore.

## Running

```bash
npm install
npm start
```

## CLI Examples

```bash
unimux list-workspaces
unimux new-workspace --title "Backend"
unimux new-split right
unimux send --enter "npm run dev"
unimux read-screen --lines 40
unimux set-status agent "Running tests" --color "#10b981"
unimux set-progress 0.75 --label "Indexing"
unimux notify --title "Build Complete" --body "All checks passed"
unimux browser open http://localhost:5173
unimux browser snapshot
```
