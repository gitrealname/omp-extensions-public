# compaction-ai-memory-summaries

Record every OMP compaction summary into [ai-memory](https://github.com/akitaonrails/ai-memory) as an immutable, timestamped wiki page.

- One page per compaction, under `compactions/<alias>/<session_id>/`.
- Sessions without an alias go to `compactions/_anonymous/<session_id>/`.
- Pages carry `session:<id>` tags, so session recall spans alias moves and anonymous runs.
- Aliases come from config, `MSG_ALIAS`, or the read-only `agent-hub-msg` registry.

The pages are browsable in the ai-memory web UI under the project page tree.

## Requirements

- OMP with extension support (`-e <file>` or an entry in the extensions list).
- For capture to land: a running ai-memory server reachable by the `ai-memory` CLI.
- For capture to land: the ai-memory OMP hook extension active for the same project. `memory_write_page` rejects a `session_id` that is not registered to that project, so this ledger cannot write alone.
- Recommended: [agent-hub-msg](../agent-hub-msg/README.md). It maintains the alias registry that this extension reads (read-only). Without it, set `alias.static` or `MSG_ALIAS`; otherwise compactions land in `_anonymous`.

## Configuration

The extension reads only its own file, never OMP `settings.json` or `config.yml`:

```
~/.omp/agent/compaction-summaries.yml
```

Set `COMPACTION_SUMMARIES_CONFIG` to use a different absolute path. See [`config.example.yml`](config.example.yml).

```yaml
enabled: true
command: ai-memory
dataDir: null
alias:
  static: null
  env: MSG_ALIAS
  hubRegistry: true
includeSubagents: false
pending:
  enabled: true
  maxEntries: 50
```

The extension talks only to the `ai-memory` CLI. It never uses an MCP client.

## Loading

```
omp -e /path/to/compaction-ai-memory-summaries/src/main.ts
```

Or register the directory in the OMP extensions list. Disable by removing it from the list or setting `enabled: false` in the extension config.

## Tools

- `compaction_recall` — newest summaries for an alias or session; `latest` for current belief, `as_of` for a point-in-time view, `full` for bodies.
- `compaction_index` — writes `compactions/<alias>/INDEX.md`, a reverse-chronological clickable timeline.

## Behaviour

- Captures on `session_compact`. Subagent sessions are skipped by default.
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
