# Unimux control protocol

Version **1**. Implemented by `electron/main/controlServer.ts` and `electron/main/controlProtocol.ts`, served by the background host (`electron/host/`, C1). Used by `bin/unimux.js` and by the Unimux app itself (`electron/main/hostClient.ts`), so another client or host can replace either side.

## Transport

- **Windows:** a named pipe, `\\.\pipe\unimux-<user-hash>-<random>`. `<user-hash>` is the first 12 hex characters of `sha256(USERDOMAIN + "\" + username)`. `<random>` is 128 random bits in hex. A new name is chosen at every launch, and there is no fixed, well-known name.
- **Unix:** a socket at `<tmpdir>/unimux-<uid>/<random>.sock`. The directory is mode 0700 and must be owned by the user. The socket is mode 0600.
- **Framing:** UTF-8 JSON, one message per line, ended by `\n` (a trailing `\r` is ignored).
- **Limits:** one message is at most **1 MiB**, not counting the newline. A longer message gets a `too_large` error and the connection is closed. At most 64 connections can be open at once. A connection must finish `hello` within 5 s or it is closed.

## Finding the pipe and a credential

| Client | Pipe | Token |
| --- | --- | --- |
| A program inside a pane | `UNIMUX_SOCKET` | `UNIMUX_TOKEN`, that pane's own token |
| The CLI outside Unimux | `socketPath` in `control.json` | `token` in `control.json`, the app credential |

`control.json` sits in the app's user data folder:

| OS | Path |
| --- | --- |
| Windows | `%APPDATA%\unimux\control.json` |
| macOS | `~/Library/Application Support/unimux/control.json` |
| Linux | `$XDG_CONFIG_HOME/unimux/control.json` |

`UNIMUX_CONTROL_FILE` overrides the path. The background host writes the file when it starts (`pid` is the host's), readable only by the owner (mode 0600; on Windows the per-user AppData ACL), and deletes it when it stops:

```json
{ "protocol": 1, "socketPath": "\\\\.\\pipe\\unimux-…", "token": "<64 hex>", "pid": 1234 }
```

When `UNIMUX_SOCKET` is set, a client must use `UNIMUX_TOKEN` and must never fall back to `control.json`. The app credential is never put in a pane's environment.

Tokens are 256-bit random values held only in memory, and every launch issues new ones. A pane token is revoked when its pane is closed.

## Messages

Every message is a JSON object with a `type`.

### 1. `hello` (client → server, must be first)

```json
{ "type": "hello", "protocol": 1, "token": "<token>", "client": "unimux-cli" }
```

Success:

```json
{ "type": "hello", "ok": true, "protocol": 1, "server": "unimux", "serverVersion": "1.0.0",
  "role": "pane", "surfaceId": "surf_…", "granted": false }
```

`role` is `"app"` (full rights) or `"pane"`. `surfaceId` and `granted` are only present for panes.

Failure (the server then closes the connection):

```json
{ "type": "hello", "ok": false, "error": { "code": "unauthorized", "message": "Missing or invalid token" } }
```

For `unsupported_protocol`, the reply also includes `"supported": [1]`. Any first message that isn't a valid `hello` (including the old unversioned `{id, command, args}` format) is answered with `unauthorized`, and the connection is closed.

### 2. `request` (client → server)

```json
{ "type": "request", "id": "42", "command": "send", "args": { "surface": "surf_…", "text": "ls", "enter": true } }
```

`id` is a string or number chosen by the client. Requests can be pipelined, and responses may arrive out of order.

### 3. `response` (server → client)

```json
{ "type": "response", "id": "42", "ok": true, "data": { … } }
{ "type": "response", "id": "42", "ok": false, "error": { "code": "forbidden", "message": "…" } }
```

`id` is `null` when the request's id couldn't be read (invalid JSON or a missing id).

### 4. `event` (server → client)

```json
{ "type": "event", "event": "<name>", "data": { … } }
```

Sent only to a connection that sent `subscribe` (see [Host messages](#host-messages-c1)). Clients must ignore event names they don't know.

## Host messages (C1)

The background host (`unimux-host`, a detached Node process) owns every PTY, the layout and the pipe; the Unimux app is a client of it. These commands need the **app** credential (a pane token gets `forbidden`) and aren't rate limited, because the app sends one per keystroke.

| Command | Args | Result |
| --- | --- | --- |
| `subscribe` | none | `{ protocol, pid, startedAt, userDataDir, build }`. From now on this connection gets the events below; a `state` event follows at once. `build` is `{ id, files }`: the compiled files the host loaded at startup (relative to `dist-electron`) and a sha256 of their paths and contents, or null. The app hashes the same files on disk; a different hash (or no `build`, from a host older than this field) means the host runs older code, and the window offers to restart it. |
| `app.call` | `{ method, params: [] }` | What the method returns. `method` is one of the renderer's IPC channels the host serves (`HOST_METHOD_NAMES` in `electron/host/methodNames.ts`, e.g. `mux:split-pane`, `pty:write`, `pty:attach`), or `client:focus [focused]`. `params` are checked against `IPC_SCHEMAS` (`electron/main/security.ts`); `null` counts as a left-out argument. Unknown methods and bad arguments get `bad_request`. |
| `app.reply` | `{ replyTo, value }` | `{ accepted }`. Answers an event that carried a `replyId`. Only the connection that was asked can answer. |
| `host.info` | none | The same as `subscribe`'s result. |

A host that runs older code answers app methods added since with `bad_request` "Unknown app method: <name>"; the app shows that as "The background host is running an older version of Unimux…" with how to restart it. A host whose protocol version the app doesn't speak rejects `hello` with `unsupported_protocol`: the app asks before ending that host by pid and starting a new one.
| `host.shutdown` | none | `{ stopping: true }`. The host then stops every PTY, saves the session, removes `control.json` and exits. |

`pty:attach` returns `{ replay, seq, exited, exitCode? }`: the screen and scrollback serialized as terminal output, and the number of the last chunk it covers. Write the replay, then only `pty.data` chunks with a higher `seq`. Split large `pty:write` input so each request stays under 1 MiB.

### Events

| Event | Data |
| --- | --- |
| `state` | The full state snapshot (`MuxStateSnapshot` in `src/shared/types.ts`), after every change. |
| `pty.data` | `{ surfaceId, data, seq }`. `seq` counts a PTY's chunks from 1. |
| `pty.exit` | `{ surfaceId, exitCode }` |
| `pty.reset` | `{ surfaceId }`. The surface got a new PTY (Restart): clear the terminal and attach again. |
| `alert` | `{ kind: "toast", title, body, surfaceId?, silent? }`, `{ kind: "flash" }` or `{ kind: "beep" }`. |
| `focus-window` | `{}`. Bring the window to the front. |
| `browser.request` | `{ replyId, request }`. Run a browser pane command and answer with `app.reply` and a `BrowserBridgeResponse` within 8 s. With no subscriber the command fails with "No Unimux window is open". |
| `confirm.request` | `{ replyId, kind: "browser-eval", script, surfaceId }`. Ask the user and answer `"deny"`, `"once"` or `"session"`. No answer (or no window) within 5 minutes counts as deny. |

`alert`, `focus-window`, `browser.request` and `confirm.request` go to the most recently subscribed client only. A client tells the host whether its window has the focus with `app.call` `client:focus [true|false]`; B3 alerts interrupt only when no window has it.

### Lifetime

- **One host per user data folder.** The host takes a lock: a pipe named `unimux-<user-hash>-host-<folder-hash>` that accepts nothing. A second host for the same folder exits at once.
- **Starting.** The app reads `control.json`. If the host named there is alive and answers, the app attaches. Otherwise it starts `<electron> dist-electron/electron/host/hostMain.js --user-data <folder>` with `ELECTRON_RUN_AS_NODE=1` (on Windows through `Start-Process`, so the host inherits none of the app's handles) and waits up to 15 s for a new `control.json`.
- **Quitting the app.** With nothing running the app sends `host.shutdown`. Otherwise it asks: keep running (the app only disconnects) or stop all (`host.shutdown`).
- **Crash.** A connection that closes without `host.shutdown` means the host died. The app says so and offers to start a new one; the layout comes back from `session.json`, with new shells.
- The host logs to `host.log` in the data folder.

## Error codes

| Code | Meaning |
| --- | --- |
| `bad_request` | Invalid JSON, or the message has the wrong shape. The connection stays open after `hello`. |
| `unauthorized` | No `hello` was sent, or the token is missing, wrong or revoked. The connection is closed. |
| `forbidden` | The token is valid, but this pane isn't allowed to run the command (see below). |
| `not_found` | Reserved for a missing target. Version 1 reports it as `failed`. |
| `too_large` | The message is over 1 MiB. The connection is closed. |
| `rate_limited` | The credential sent too many requests, or there are too many open connections. |
| `unsupported_protocol` | The `hello.protocol` version isn't supported. See `supported`. |
| `failed` | The command ran and failed (unknown command, missing pane, and so on). |

**Rate limit:** each credential has a token bucket holding 200 requests, refilled at 100 per second. The app credential has one bucket, and each pane has its own. A request over the limit gets `rate_limited` and isn't run.

## Permissions

The **app** credential can run every command. Requests from the app may name a calling pane with `args.callerSurfaceId`, `callerWorkspaceId` and `callerPaneId`, which commands then target by default.

For a **pane** credential, the server always sets the caller ids from the token and overwrites any in `args`. Without the user's grant, a pane can only run these commands, and only about itself:

`ping`, `identify` (without the focused-pane information), `notify`, `status`, `set-status`, `clear-status`, `set-progress`, `clear-progress`, `log`, `clear-log`, `read-screen`, `send`, `send-key`, `wait`.

If an explicit `--surface`, `--pane` or `--workspace` resolves to any other surface, the server answers `forbidden` (so `send --workspace W` is refused when W's focused pane isn't the caller). All other commands need the grant, including `send` and `send-key` to any other pane, splits, closing, `spawn`, `tree`, `list` and the other listings, `wait` on another pane, notifications, and every `browser` and `open-url` command.

The user grants control per pane, from the terminal's context menu ("Allow control of other panes"). A granted pane shows an amber shield on its tab. The grant can be revoked the same way. Grants last for the current run only, and the renderer can't set them through `update-surface`.

## Commands

The command names and `args` match the CLI's (see `unimux --help` and `ControlServer.dispatch`). The target is resolved in this order: `surface`, then `pane`, then `workspace` (that workspace's focused pane), then the caller, then the active workspace's focused pane.

E10 commands:

- `list`: every workspace (`workspaceId`, `title`, `folder`, `branch`, `ports`) with its panes and surfaces; a terminal has `cwd`, `state` (the B1 state, `exited`, or null), `agent` and `message`; a browser has `url`.
- `spawn` (`args.command`, optional `title`, `cwd`, `shell`): splits the target pane to the right with a new terminal and types the command at its first prompt. Returns `{ workspaceId, paneId, surfaceId }`. The CLI takes the command after `--`.
- `wait` (`args.state`: `waiting` | `done` | `error` | `running` | `idle`, optional `args.timeout` in seconds): answers once the target pane's agent is in that state, at once if it already is. `done` means idle or exited, so a pane with no agent yet keeps waiting. It fails when the pane closes, after `timeout`, or when the connection closes. The CLI then has no request timeout of its own.

`status` (`args.state`: `waiting` | `running` | `done` | `error`, optional `args.message`) reports the target terminal pane's agent state (B1); `done` shows as idle. A `notify` aimed at a terminal pane (not a bare `--workspace`) also reports that pane as waiting, or as error for `level: "error"`.

## Compatibility rules

- A server lists every version it speaks in `supported`. A client sends the highest version it supports.
- Within a version, fields may be **added** to responses and events, and clients must ignore unknown fields. Removing or changing the meaning of a field needs a new version.
