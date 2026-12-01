#!/usr/bin/env node
'use strict';

const net = require('node:net');

function getDefaultSocketPath() {
  if (process.env.UNIMUX_SOCKET) return process.env.UNIMUX_SOCKET;
  if (process.env.CMUX_SOCKET_PATH) return process.env.CMUX_SOCKET_PATH;
  return process.platform === 'win32' ? '\\\\.\\pipe\\unimux' : '/tmp/unimux.sock';
}

const BOOLEAN_FLAGS = new Set([
  'enter',
  'e',
  'json',
  'help',
  'h',
  'unread',
  'new-split',
  'no-activate',
]);

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith('-') && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function sendControlRequest(socketPath, command, args) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buffer = '';
    const id = `cli_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error(`Timed out connecting to Unimux socket: ${socketPath}`));
    }, 8000);

    client.on('connect', () => {
      client.write(`${JSON.stringify({ id, command, args })}\n`);
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        const line = buffer.slice(0, nl).trim();
        client.end();
        try {
          const resp = JSON.parse(line);
          if (resp.ok) resolve(resp.data);
          else reject(new Error(resp.error || 'Command failed'));
        } catch (err) {
          reject(err);
        }
      }
    });

    client.on('error', (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Cannot connect to Unimux (${socketPath}). Is the Unimux app running?\n${err.message}`,
        ),
      );
    });
  });
}

function printHelp() {
  console.log(`unimux (cmux-compatible workspace multiplexer CLI)

Usage:
  unimux <command> [args] [--flags]

Workspace & Pane Commands:
  ping                               Check connection to Unimux
  identify                           Show focused & caller workspace/pane/surface IDs
  tree                               Show full workspace/pane/surface hierarchy
  list-workspaces                    List all workspaces
  new-workspace [--title T] [--cwd D] [--shell S] [--url U]
  select-workspace <id|name|index>   Switch active workspace
  rename-workspace [--workspace W] <title>
  close-workspace [--workspace W]
  list-panes [--workspace W]
  list-pane-surfaces [--workspace W] [--pane P]
  new-split <left|right|up|down> [--type terminal|browser] [--url U] [--cwd D]
  new-surface [--type terminal|browser] [--url U] [--pane P]
  focus-pane <--direction left|right|up|down | --pane P>
  close-surface [--surface S]
  close-pane [--pane P]
  toggle-zoom

Terminal I/O Commands:
  send [--surface S] [--enter] <text>      Send text to a terminal surface
  send-key [--surface S] <key>             Send special key (enter, tab, ctrl-c, esc, up, ...)
  read-screen [--surface S] [--lines 80]   Read plain-text buffer of a terminal surface

Agent & Sidebar Telemetry:
  notify --title <T> [--body <B>] [--level info|success|warn|error]
  list-notifications [--unread]
  clear-notifications [--workspace W]
  set-status <key> <label> [--color hex]
  clear-status <key>
  set-progress <0..1> [--label L]
  clear-progress
  log [--level info|warn|error|success] [--source S] <message>
  clear-log

Embedded Browser Commands:
  open-url <url> [--new-split]
  browser open <url>
  browser navigate <url> [--surface S]
  browser back | forward | reload | url [--surface S]
  browser snapshot [--surface S]
  browser eval <js> [--surface S]

Global Flags:
  --json                             Print raw JSON response
  --socket <path>                    Override control pipe/socket path
  --workspace <id|name>              Target workspace
  --pane <id>                        Target pane
  --surface <id>                     Target surface

Targeting:
  Run inside a Unimux pane, commands act on that pane (and its workspace) by default.
  Outside Unimux they act on the focused pane of the active workspace.
  --surface, --pane and --workspace override this, in that order of priority.
`);
}

async function main() {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help' || flags.help || flags.h) {
    printHelp();
    process.exit(0);
  }

  const socketPath = typeof flags.socket === 'string' ? flags.socket : getDefaultSocketPath();
  const baseArgs = {
    workspace: flags.workspace || flags.w,
    pane: flags.pane || flags.p,
    surface: flags.surface || flags.s,
    callerWorkspaceId: process.env.UNIMUX_WORKSPACE_ID,
    callerPaneId: process.env.UNIMUX_PANE_ID,
    callerSurfaceId: process.env.UNIMUX_SURFACE_ID,
  };

  let rpcCommand = cmd;
  let rpcArgs = { ...baseArgs };

  switch (cmd) {
    case 'ping':
    case 'identify':
    case 'tree':
    case 'list-workspaces':
    case 'list-panes':
    case 'list-pane-surfaces':
    case 'close-surface':
    case 'close-pane':
    case 'toggle-zoom':
    case 'clear-notifications':
    case 'clear-progress':
    case 'clear-log':
      break;

    case 'new-workspace':
      rpcArgs = {
        ...baseArgs,
        title: flags.title,
        cwd: flags.cwd,
        color: flags.color,
        shell: flags.shell,
        url: flags.url,
        activate: flags['no-activate'] ? false : true,
      };
      break;

    case 'select-workspace':
      rpcArgs = { ...baseArgs, workspace: positionals[1] || baseArgs.workspace };
      break;

    case 'rename-workspace':
      rpcArgs = { ...baseArgs, title: flags.title || positionals.slice(1).join(' ') };
      break;

    case 'close-workspace':
      rpcArgs = { ...baseArgs, workspace: positionals[1] || baseArgs.workspace };
      break;

    case 'new-split':
      rpcArgs = {
        ...baseArgs,
        direction: positionals[1] || flags.direction || 'right',
        type: flags.type || (flags.url ? 'browser' : 'terminal'),
        url: flags.url,
        cwd: flags.cwd,
        shell: flags.shell,
      };
      break;

    case 'new-surface':
      rpcArgs = {
        ...baseArgs,
        type: flags.type || (flags.url ? 'browser' : 'terminal'),
        url: flags.url,
        cwd: flags.cwd,
        shell: flags.shell,
      };
      break;

    case 'focus-pane':
      rpcArgs = {
        ...baseArgs,
        direction: flags.direction || positionals[1],
        pane: flags.pane || baseArgs.pane,
      };
      break;

    case 'select-surface':
      rpcArgs = { ...baseArgs, surface: positionals[1] || baseArgs.surface };
      break;

    case 'send':
      rpcArgs = {
        ...baseArgs,
        text: positionals.slice(1).join(' '),
        enter: Boolean(flags.enter || flags.e),
      };
      break;

    case 'send-key':
      rpcArgs = { ...baseArgs, key: positionals[1] || flags.key };
      break;

    case 'read-screen':
      rpcArgs = {
        ...baseArgs,
        lines: flags.lines ? Number(flags.lines) : 80,
      };
      break;

    case 'notify':
      rpcArgs = {
        ...baseArgs,
        title: flags.title || positionals[1] || 'Unimux',
        subtitle: flags.subtitle,
        body: flags.body || positionals.slice(2).join(' ') || '',
        level: flags.level || 'info',
      };
      break;

    case 'list-notifications':
      rpcArgs = { ...baseArgs, unreadOnly: Boolean(flags.unread) };
      break;

    case 'set-status':
      rpcArgs = {
        ...baseArgs,
        key: positionals[1] || flags.key,
        label: positionals.slice(2).join(' ') || flags.label || '',
        color: flags.color,
        icon: flags.icon,
      };
      break;

    case 'clear-status':
      rpcArgs = { ...baseArgs, key: positionals[1] || flags.key };
      break;

    case 'set-progress':
      rpcArgs = {
        ...baseArgs,
        value: Number(positionals[1] ?? flags.value),
        label: flags.label,
      };
      break;

    case 'log':
      rpcArgs = {
        ...baseArgs,
        message: positionals.slice(1).join(' ') || flags.message || '',
        level: flags.level || 'info',
        source: flags.source,
      };
      break;

    case 'open-url':
      rpcArgs = {
        ...baseArgs,
        url: positionals[1] || flags.url,
        newSplit: Boolean(flags['new-split']),
        direction: flags.direction || 'right',
      };
      break;

    case 'browser': {
      const action = positionals[1] || 'open';
      rpcArgs = {
        ...baseArgs,
        action,
        url: action === 'open' || action === 'navigate' ? positionals[2] || flags.url : flags.url,
        code: action === 'eval' ? positionals.slice(2).join(' ') : flags.code,
      };
      break;
    }

    default:
      console.error(`Unknown command: ${cmd}\nRun "unimux --help" for usage.`);
      process.exit(1);
  }

  const data = await sendControlRequest(socketPath, rpcCommand, rpcArgs);

  if (flags.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  // Clean human-friendly formatting for common commands
  if (cmd === 'read-screen' && data && typeof data.content === 'string') {
    console.log(data.content);
  } else if (cmd === 'list-workspaces' && Array.isArray(data)) {
    for (const w of data) {
      const marker = w.active ? '*' : ' ';
      const git = w.gitBranch ? ` [${w.gitBranch}]` : '';
      const ports = w.ports && w.ports.length ? ` :${w.ports.join(',:')}` : '';
      const unread = w.unreadCount ? ` (${w.unreadCount} unread)` : '';
      console.log(`${marker} ${w.index}. ${w.title}${git}${ports}${unread}  (${w.id})  ${w.cwd}`);
    }
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
