# Unimux control protocol

Version **1**. Implemented by `electron/main/controlServer.ts` and `electron/main/controlProtocol.ts`. Used by `bin/unimux.js`. The background host (C1) will serve the same protocol, so another client or host can replace either side.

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

`UNIMUX_CONTROL_FILE` overrides the path. The app writes the file at startup, readable only by the owner (mode 0600; on Windows the per-user AppData ACL), and deletes it on quit:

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

### 4. `event` (server → client, reserved)

```json
{ "type": "event", "event": "<name>", "data": { … } }
```

Version 1 servers don't send events yet. Clients must ignore event names they don't know. C1 will add subscriptions for output streaming, state changes and so on.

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

`ping`, `identify` (without the focused-pane information), `notify`, `status`, `set-status`, `clear-status`, `set-progress`, `clear-progress`, `log`, `clear-log`, `read-screen`, `send`, `send-key`.

If an explicit `--surface`, `--pane` or `--workspace` resolves to any other surface, the server answers `forbidden` (so `send --workspace W` is refused when W's focused pane isn't the caller). All other commands need the grant, including `send` and `send-key` to any other pane, splits, closing, `tree`, the listings, notifications, and every `browser` and `open-url` command.

The user grants control per pane, from the terminal's context menu ("Allow control of other panes"). A granted pane shows an amber shield on its tab. The grant can be revoked the same way. Grants last for the current run only, and the renderer can't set them through `update-surface`.

## Commands

The command names and `args` match the CLI's (see `unimux --help` and `ControlServer.dispatch`). The target is resolved in this order: `surface`, then `pane`, then `workspace` (that workspace's focused pane), then the caller, then the active workspace's focused pane.

`status` (`args.state`: `waiting` | `running` | `done` | `error`, optional `args.message`) reports the target terminal pane's agent state (B1); `done` shows as idle. A `notify` aimed at a terminal pane (not a bare `--workspace`) also reports that pane as waiting, or as error for `level: "error"`.

## Compatibility rules

- A server lists every version it speaks in `supported`. A client sends the highest version it supports.
- Within a version, fields may be **added** to responses and events, and clients must ignore unknown fields. Removing or changing the meaning of a field needs a new version.
