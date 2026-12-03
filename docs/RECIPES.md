# Workspace recipes (`unimux.json`)

A recipe describes a workspace: its panes and layout, what runs in each terminal, environment
variables and browser URLs. Put `unimux.json` in a repo and use **File → Open Recipe…** (or the
palette). Unimux shows what the recipe will run and opens nothing until you click **Open**: only
open recipes you trust. **File → Save Workspace as Recipe** writes the current workspace's layout
into its folder (it asks before replacing a `unimux.json`).

The schema is [`unimux.schema.json`](unimux.schema.json); point `$schema` at it for completion
and checks in your editor. Errors name the field and what's wrong, e.g.
`layout.second.pane[0].command: must be a string`.

```json
{
  "$schema": "https://github.com/Ronnit-Nath/unimux/blob/main/docs/unimux.schema.json",
  "name": "shop",
  "env": { "NODE_ENV": "development" },
  "layout": {
    "split": "right",
    "ratio": 0.6,
    "first": { "pane": [{ "title": "agent", "agent": "claude" }] },
    "second": {
      "split": "down",
      "first": { "pane": [{ "title": "web", "cwd": "web", "command": "npm run dev", "env": { "PORT": "5173" } }] },
      "second": { "pane": [{ "url": "http://localhost:5173" }] }
    }
  },
  "browser": "https://example.com"
}
```

| Field | Meaning |
| --- | --- |
| `name` | The workspace title (default: the folder name). |
| `env` | Variables for every terminal. Names are letters, digits and `_`; `UNIMUX_*` are Unimux's own. |
| `layout` | A node: `{ "pane": [tabs] }`, or `{ "split": "right" \| "down", "ratio": 0.1–0.9, "first": node, "second": node }`. |
| `browser` | A browser split on the right of the layout. |

A tab is a terminal or, with `url` (http/https), a browser. Terminal tabs take `title`, `cwd`
(relative to the recipe's folder, and must stay inside it), `command` (typed at the first
prompt) **or** `agent` (an agent id from Settings → Agents; its command is typed), `env` (added
to the recipe's) and `shell` (a shell profile id). Terminals keep their variables after a
restart. Saving writes titles, folders, variables, running agents and browser URLs; commands
typed into a shell aren't known, so they're left out.
