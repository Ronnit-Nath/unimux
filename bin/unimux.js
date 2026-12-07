#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// Keep in sync with electron/main/controlProtocol.ts and docs/PROTOCOL.md.
const PROTOCOL_VERSION = 1;

/**
 * The user data folder of the app this CLI belongs to (G1): an installed Unimux keeps bin/ in
 * resources/app.asar.unpacked and uses "Unimux"; a dev checkout's app (npm start) uses
 * "Unimux-dev", so each CLI talks to its own app when run outside Unimux.
 */
function userDataName(binDir = __dirname) {
  return /[\\/]app\.asar\.unpacked[\\/]/i.test(binDir + path.sep) ? 'Unimux' : 'Unimux-dev';
}

/** Where the running app writes control.json (its user data folder). */
function defaultControlFilePath() {
  if (process.env.UNIMUX_CONTROL_FILE) return process.env.UNIMUX_CONTROL_FILE;
  const home = os.homedir();
  let base;
  if (process.platform === 'win32') {
    base = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  } else if (process.platform === 'darwin') {
    base = path.join(home, 'Library', 'Application Support');
  } else {
    base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  }
  return path.join(base, userDataName(), 'control.json');
}

function readControlFile() {
  const file = defaultControlFilePath();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof raw.socketPath === 'string' && typeof raw.token === 'string') return raw;
  } catch {
    // missing or unreadable
  }
  return null;
}

/**
 * Inside a pane: UNIMUX_SOCKET + the pane's own UNIMUX_TOKEN, never the app credential.
 * Outside Unimux: the pipe and app credential from control.json. --socket overrides the pipe.
 */
function resolveConnection(socketFlag) {
  if (process.env.UNIMUX_SOCKET) {
    const token = process.env.UNIMUX_TOKEN;
    if (!token) {
      throw new Error(
        'UNIMUX_SOCKET is set but UNIMUX_TOKEN is missing. Run this from a Unimux pane, or unset UNIMUX_SOCKET.',
      );
    }
    return { socketPath: socketFlag || process.env.UNIMUX_SOCKET, token };
  }
  if (process.env.UNIMUX_TOKEN && socketFlag) {
    return { socketPath: socketFlag, token: process.env.UNIMUX_TOKEN };
  }
  const control = readControlFile();
  if (!control) {
    throw new Error(
      `Unimux doesn't seem to be running (no ${defaultControlFilePath()}). Start the app first.`,
    );
  }
  return { socketPath: socketFlag || control.socketPath, token: control.token };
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
  // Everything after a bare `--` is a command line (unimux spawn -- npm run dev).
  let rest = null;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      rest = argv.slice(i + 1);
      break;
    }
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
  return { positionals, flags, rest };
}

function sendControlRequest(conn, command, args, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(conn.socketPath);
    let buffer = '';
    let helloDone = false;
    const id = `cli_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // wait blocks until a pane gets to a state: no timeout of our own unless asked (0 = none).
    const timer = timeoutMs
      ? setTimeout(() => {
          client.destroy();
          reject(new Error(`Timed out talking to Unimux at ${conn.socketPath}`));
        }, timeoutMs)
      : null;
    const finish = (fn, value) => {
      if (timer) clearTimeout(timer);
      client.end();
      fn(value);
    };
    const failWith = (error) => {
      const code = error && error.code ? ` (${error.code})` : '';
      const message = (error && error.message) || 'Command failed';
      return new Error(`Error${code}: ${message}`);
    };

    client.on('connect', () => {
      client.write(
        `${JSON.stringify({ type: 'hello', protocol: PROTOCOL_VERSION, token: conn.token, client: 'unimux-cli' })}\n`,
      );
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (err) {
          finish(reject, err);
          return;
        }
        if (!helloDone) {
          if (msg.type !== 'hello' || !msg.ok) {
            finish(reject, failWith(msg.error));
            return;
          }
          helloDone = true;
          client.write(`${JSON.stringify({ type: 'request', id, command, args })}\n`);
          continue;
        }
        if (msg.type === 'response' && (msg.id === id || msg.id === null)) {
          if (msg.ok) finish(resolve, msg.data);
          else finish(reject, failWith(msg.error));
          return;
        }
      }
    });

    client.on('error', (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Cannot connect to Unimux (${conn.socketPath}). Is the Unimux app running?\n${err.message}`,
        ),
      );
    });
  });
}

function printHelp() {
  console.log(`unimux (Unimux workspace multiplexer CLI)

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

Agents & Automation:
  list                                     Every workspace, pane and surface with its state
  spawn [--workspace W] [--title T] -- <command>
                                           A new pane in that workspace running <command>
  wait [--pane P | --surface S] --state waiting|done|error|running|idle [--timeout SEC]
                                           Block until the pane's agent is in that state
                                           ("done": it finished or exited)

Terminal I/O Commands:
  send [--surface S] [--enter] <text>      Send text to a terminal surface
  send-key [--surface S] <key>             Send special key (enter, tab, ctrl-c, esc, up, ...)
  read-screen [--surface S] [--lines 80]   Read plain-text buffer of a terminal surface

Agent & Sidebar Telemetry:
  status waiting|running|done|error ["message"]
                                     Report this pane's agent state (shown on the pane,
                                     its tab and the sidebar; "done" means idle)
  notify --title <T> [--body <B>] [--level info|success|warn|error]
  list-notifications [--unread]
  clear-notifications [--workspace W]
  set-status <key> <label> [--color hex]
  clear-status <key>
  set-progress <0..1> [--label L]
  clear-progress
  log [--level info|warn|error|success] [--source S] <message>
  clear-log

Agent Hooks (installed from Settings > Agents; do nothing outside Unimux):
  hook claude notification|stop|user-prompt-submit   (event JSON on stdin)
  hook codex '<json>'                                (Codex notify payload)
  hook gemini before-agent|after-agent|notification  (Gemini CLI hooks, JSON on stdin)
  hook copilot user-prompt-submitted|agent-stop|notification  (Copilot CLI hooks)

Embedded Browser Commands:
  open-url <url> [--new-split]
  browser open <url>
  browser navigate <url> [--surface S]
  browser back | forward | reload | url [--surface S]
  browser snapshot [--surface S]
  browser eval <js> [--surface S]

Global Flags:
  --json                             Print raw JSON response
  --socket <path>                    Override the control pipe path
  --workspace <id|name>              Target workspace
  --pane <id>                        Target pane
  --surface <id>                     Target surface

Targeting:
  Run inside a Unimux pane, commands act on that pane (and its workspace) by default.
  Outside Unimux they act on the focused pane of the active workspace.
  --surface, --pane and --workspace override this, in that order of priority.

Permissions:
  Inside a pane the CLI uses that pane's own token (UNIMUX_TOKEN). By default a pane can
  only report about, read and type into itself: status, notify, set-status, set-progress, log,
  read-screen, send, send-key, wait (on itself), identify, ping. Anything else (other panes, splits,
  closing, browser) needs "Allow control of other panes" from the pane's menu in Unimux.
  Outside Unimux the CLI reads the app credential from the user-only control.json
  (UNIMUX_CONTROL_FILE overrides its location).
`);
}

function readStdin(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let text = '';
    const done = () => {
      clearTimeout(timer);
      process.stdin.pause();
      resolve(text);
    };
    const timer = setTimeout(done, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      text += chunk;
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

function firstLine(value) {
  if (typeof value !== 'string') return undefined;
  const line = value.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 300) : undefined;
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/**
 * `unimux hook <agent> <event|payload>`: run by Claude Code hooks and Codex's notify setting
 * (B2; installed from Settings). Turns the agent's event into `unimux status`. It must never
 * get in the agent's way: outside Unimux (no UNIMUX_SOCKET) it does nothing, it never prints
 * (Claude Code adds a UserPromptSubmit hook's output to the prompt), and it always exits 0.
 *   claude notification         -> waiting, with the notification's message (JSON on stdin)
 *   claude user-prompt-submit   -> running
 *   claude stop                 -> done
 *   codex '<json>'              -> done on "agent-turn-complete" (JSON as the last argument)
 *   gemini before-agent | after-agent | notification   (E0; JSON on stdin)
 *                               -> running | done | waiting. Gemini CLI parses a hook's stdout
 *                                  as JSON, so `{}` is printed for it (main prints it).
 *   copilot user-prompt-submitted | agent-stop | notification   (E0; JSON on stdin)
 *                               -> running | done | waiting (done for an idle notification)
 */
async function runHook(positionals) {
  if (!process.env.UNIMUX_SOCKET || !process.env.UNIMUX_TOKEN) return;
  const agent = positionals[1];
  let state;
  let message;
  if (agent === 'claude') {
    const event = positionals[2];
    const data = parseJson(await readStdin(1500));
    if (event === 'notification') {
      state = 'waiting';
      message = firstLine(data.message);
    } else if (event === 'stop') {
      state = 'done';
    } else if (event === 'user-prompt-submit') {
      state = 'running';
    }
  } else if (agent === 'gemini' || agent === 'copilot') {
    const event = positionals[2];
    const data = parseJson(await readStdin(1500));
    if (event === 'before-agent' || event === 'user-prompt-submitted') {
      state = 'running';
    } else if (event === 'after-agent' || event === 'agent-stop') {
      state = 'done';
    } else if (event === 'notification') {
      const type = String(data.notification_type || '').toLowerCase();
      state = type.includes('idle') ? 'done' : 'waiting';
      message = state === 'waiting' ? firstLine(data.message) : undefined;
    }
  } else if (agent === 'codex') {
    const data = parseJson(positionals[positionals.length - 1] || '{}');
    if (data.type === 'agent-turn-complete') {
      state = 'done';
      message = firstLine(data['last-assistant-message']);
    }
  }
  if (!state) return;
  await sendControlRequest(
    { socketPath: process.env.UNIMUX_SOCKET, token: process.env.UNIMUX_TOKEN },
    'status',
    {
      state,
      message,
      callerWorkspaceId: process.env.UNIMUX_WORKSPACE_ID,
      callerPaneId: process.env.UNIMUX_PANE_ID,
      callerSurfaceId: process.env.UNIMUX_SURFACE_ID,
    },
  );
}

async function main() {
  const { positionals, flags, rest } = parseCliArgs(process.argv.slice(2));
  const cmd = positionals[0];

  if (cmd === 'hook') {
    try {
      await runHook(positionals);
    } catch {
      // never fail the agent that ran the hook
    }
    // Gemini CLI reads a hook's stdout as JSON: an empty object changes nothing.
    if (positionals[1] === 'gemini') process.stdout.write('{}\n', () => process.exit(0));
    else process.exit(0);
    return;
  }

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help' || flags.help || flags.h) {
    printHelp();
    process.exit(0);
  }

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

  let requestTimeoutMs = 8000;
  switch (cmd) {
    // E10
    case 'list':
      break;

    case 'spawn': {
      const command = rest && rest.length ? rest.join(' ') : positionals.slice(1).join(' ');
      if (!command) throw new Error('Usage: unimux spawn [--workspace <name>] [--title <t>] -- <command>');
      rpcArgs = { ...baseArgs, command, title: flags.title, cwd: flags.cwd, shell: flags.shell };
      break;
    }

    case 'wait': {
      const state = flags.state || positionals[1];
      if (!state) throw new Error('Usage: unimux wait [--pane P | --surface S] --state waiting|done|error|running|idle [--timeout <seconds>]');
      const timeout = flags.timeout !== undefined ? Number(flags.timeout) : undefined;
      rpcArgs = { ...baseArgs, state, ...(timeout !== undefined && Number.isFinite(timeout) ? { timeout } : {}) };
      // The server stops at --timeout; give the answer a few seconds to arrive.
      requestTimeoutMs = timeout !== undefined && Number.isFinite(timeout) ? (timeout + 5) * 1000 : 0;
      break;
    }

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

    case 'status':
      rpcArgs = {
        ...baseArgs,
        state: positionals[1] || flags.state,
        message: positionals.slice(2).join(' ') || flags.message,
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

  const conn = resolveConnection(typeof flags.socket === 'string' ? flags.socket : undefined);
  const data = await sendControlRequest(conn, rpcCommand, rpcArgs, requestTimeoutMs);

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
