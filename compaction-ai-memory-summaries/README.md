# compaction-ai-memory-summaries

Record every OMP compaction summary into [ai-memory](https://github.com/akitaonrails/ai-memory) as an immutable, timestamped wiki page.

- One ai-memory project per alias, under workspace `compactions`.
- One page per compaction, under `timeline/<YYYY-MM-DD>/<session_id>/` in that project.
- OMP 19.7+ context-shake / spotlight reductions are recorded too: OMP persists them as custom entries whose `customType` matches `shake-*` (currently `shake-delta-v1`). The extension watches for new ones and writes a page per reduction with the same timeline layout and a `context-shake` tag.
- The date folder uses the configured timezone, default `America/New_York`.
- Sessions without an alias go to the `_anonymous` project.
- Pages carry `session:<id>` tags, so session recall spans alias moves and anonymous runs.
- Aliases come from config, `MSG_ALIAS`, or the read-only `agent-hub-msg` registry.

The pages are browsable in the ai-memory web UI under the project page tree.

## Requirements

- OMP with extension support (`-e <file>` or an entry in the extensions list).
- For capture to land: a running ai-memory server reachable by the `ai-memory` CLI.
- The extension writes to an alias project and omits `session_id`, so it does not require the ai-memory OMP hook extension. The page keeps the session tag and body field.
- Recommended: [agent-hub-msg](../agent-hub-msg/README.md). It maintains the alias registry that this extension reads (read-only). Without it, set `alias.static` or `MSG_ALIAS`; otherwise compactions land in `_anonymous`.

## Configuration

The extension reads only its own file, never OMP `settings.json` or `config.yml`:

```
~/.omp/agent/compaction-summaries.yml
```

Set `COMPACTION_SUMMARIES_CONFIG` to use a different absolute path. See [`config.example.yml`](config.example.yml).

The extension reads the config when it loads. Restart the OMP session after changing it; a running session keeps the old scope until restart.

```yaml
enabled: true
command: ai-memory
dataDir: null
workspace: null
anonymousProject: _anonymous
requireAlias: false
timezone: America/New_York
alias:
  static: null
  env: MSG_ALIAS
  hubRegistry: true
includeSubagents: false
pending:
  enabled: true
  maxEntries: 50
startupCheckpoint:
  enabled: true
  includeAnonymous: false
  maxChars: 1200
```

The extension talks only to the `ai-memory` CLI. It never uses an MCP client.

### `compactions` workspace

Set `workspace` to keep compactions out of the default project list:

```yaml
workspace: compactions
```

The alias becomes the project name:

```text
compactions/neon
compactions/insurance
compactions/_anonymous
```

The first write creates the workspace and project. Each project has its own page tree, `INDEX.md`, and search scope. `compaction_recall` uses the alias project for alias queries and a global session-id text query plus exact path filter for session lookups.

```text
compactions/insurance
├── INDEX.md
└── timeline/
    ├── 2026-11-27/
    │   └── 6d696560-.../
    │       └── 20261128T011237Z-48247074.md
    └── 2026-11-28/
        └── 6d696560-.../
            └── 20261128T065915Z-c98602e5.md
```

The date folder is local, so all compactions for one New York day share a folder.

Writes to a named project omit `session_id`, because the OMP session is registered to the cwd project. The page still carries the `session:<id>` tag and the session field in its body.

### Anonymous sessions

`anonymousProject` controls the project name for sessions with no alias. `requireAlias: false` keeps a safety net. Set `requireAlias: true` to skip unaliased compactions and log the session id instead.

### Timezone

`timezone` is an IANA zone name. The default is `America/New_York`; `ET`, `ETC/ET`, `EST`, `EDT`, and `US/Eastern` are accepted aliases.

Titles, page headings, recall output, and index lines show the compact UTC stamp followed by the local time in parentheses:

```
20261127T124501Z (11/27/2026 07:45:01)
```

An invalid zone logs a warning and falls back to UTC.

## Loading

```
omp -e /path/to/compaction-ai-memory-summaries/src/main.ts
```

Or register the directory in the OMP extensions list. Disable by removing it from the list or setting `enabled: false` in the extension config.

## Tools

- `compaction_recall` — newest summaries for an alias or session; `latest` for current belief, `as_of` for a point-in-time view, `full` for bodies.
- `compaction_index` — writes `INDEX.md` in the alias project, a reverse-chronological clickable timeline.

## Behaviour

- Captures on `session_compact`. Subagent sessions are skipped by default.
- Context-shake / spotlight reductions are scanned from the session entries on `session_start`, `session_switch`, `auto_compaction_end` (actions `shake` / `spotlight`) and `agent_end`. An entry is matched when `type` is `custom` and `customType` starts with `shake-` / `shake_` / `shake.` (prefix match keeps future versions such as `shake-delta-v2` working). Entries that already existed when the extension loaded are ignored, so a restart never backfills history; each new entry is written once and keyed by its entry id. Manual `/compact shake` is covered by the `agent_end` scan.
- Each page records the session cwd, because summary paths are cwd-relative and an alias project can span sessions with different cwds.
- On the first prompt of a new or cleared session, injects the latest checkpoint for the resolved alias. A resumed session is skipped because its history is already loaded. Anonymous projects are skipped unless `startupCheckpoint.includeAnonymous` is true.
- The checkpoint contains a stock `memory_read_page` call, not the extension tool, so any agent can use it.
- With `requireAlias: true`, a session without an alias is skipped and its id is logged.
- Duplicate summaries (identical `content_sha256`) are skipped.
- If the `ai-memory` CLI is missing or the server is unreachable, the write is skipped, a warning is logged, and the record is queued as a pending write. The extension keeps running.
- Pending writes are a bounded local queue (`~/.omp/agent/compaction-summaries/pending-writes.jsonl`, default 50 records). The oldest record is dropped when the cap is exceeded.
- The queue is retried on `session_start` and then every `pending.retryIntervalMs` (default 30 s) while the extension is loaded. A successful retry removes the record.
- The cap applies only to writes that never reached ai-memory. Pages already stored in ai-memory are not deleted or aged out by this queue.
- `timeoutMs` is the write budget (default 30 s); recall/index queries use the same budget because `memory_query` can be slow on a large store.
- Summaries are stored verbatim except for built-in secret redaction and optional `redactPatterns`.
- Never writes `sessions/<session_id>.md`; that page belongs to ai-memory consolidation.

## Design

Local-only notes live in `.design.md` (git-ignored).
