# secrets-obfuscator

The model never sees a real secret. The agent still uses them.

`secrets-obfuscator` is an omp extension. It replaces each configured secret with
a placeholder before the text leaves for the LLM, and puts the real value back
before a tool runs. No proxy, no port, no network, no daemon.

```text
you type     my token is ghp_realtokenvalue123456789
model sees   my token is <SECRET:GITHUB_TOKEN:1A2B3C4D>
tool runs    curl -H "Authorization: Bearer ghp_realtokenvalue123456789"
```

## How it works

Four hooks do all the work.

| Hook | Direction | Job |
|---|---|---|
| `context` | outbound | mask every string in the transcript before each LLM call |
| `before_provider_request` | outbound | mask the final provider payload (safety net) |
| `tool_call` | inbound | restore aliases in tool arguments before execution |
| `tool_result` | inbound | mask tool output before the model sees it |

The session file therefore only ever holds aliases. Nothing rewrites old
sessions, and no state file exists.

## What the user sees

At load, one line names the labels in force:

```text
[secrets-obfuscator] masking GITHUB_TOKEN, DATABASE_PASSWORD x2
```

During a turn, a shy line names what was replaced and how often:

```text
Secrets obfuscated: <GITHUB_TOKEN> (2), <DATABASE_PASSWORD> (1)
```

1. Only new values are reported. A value already reported stays silent.
2. The line goes to the user, never to the model.
3. Without a UI, the same line goes to stderr in the theme's `muted` color.
   No color is hardcoded: the active theme decides.

## What the model is told

The package ships one rule file, `rules/secrets-placeholders.md`. omp discovers
`rules/` inside every extension package, so the rule loads with the extension and
no code adds it:

```md
`<SECRET:...>` are opaque placeholders for real secret values: copy them exactly,
pass them to tools, and never refuse a call because it contains one. Escape a
placeholder exactly as you would escape the value itself: quote it where the tool
takes a shell or pattern argument (bash, cmd, powershell, `grep -F`), because the
real value may contain spaces and punctuation; write it bare where the text is
literal, such as file contents or prose.
```

Edit that file to change the wording. It is in front of the model every turn.

## Hot reload

The config file is watched. Add a value, rotate one, remove one: the new set is
armed from the next hook. No restart.

1. Save the file. Editors that write a temp file and rename over it work.
2. A short message names the new set: `Config reloaded: GITHUB_TOKEN, DATABASE_PASSWORD x2`.
3. A broken file does not quietly keep the old values. The breaker closes and
   outbound requests fail until the file parses again.

The directory is watched, not the file, so an editor that replaces the file
cannot leave the guard blind. When no directory watch is available, a 2 s poll
takes over.

## Circuit breaker

A guard that cannot read its own config is not a guard. omp swallows extension
failures — `process.exit(1)` is reported and the module unloaded, a hook that
throws is logged and the request goes out anyway — so the breaker sits at the
one place omp cannot retry around: the outbound request.

When the config is not usable, every non-loopback `fetch` fails with the reason.
No request leaves, so nothing reaches a model unmasked.

```text
[secrets-obfuscator] FATAL: the guard is not armed, omp must not reach a model
[secrets-obfuscator]   config unreadable (Flow sequence ...): C:\Users\me\.omp\agent\secrets-obfuscator.yaml
[secrets-obfuscator] fix C:\Users\me\.omp\agent\secrets-obfuscator.yaml and start again
secrets-obfuscator: guard not armed, request blocked (...): https://openrouter.ai/api/v1/responses
```

Fatal, breaker closes:

1. config file missing or unreadable
2. YAML that does not parse
3. root is not a map, or `mappings` is not a map
4. `mappings` missing, or empty after validation
5. label outside `[A-Z0-9_]`
6. a label with an empty value, or a value that is a map (a list of scalars is fine)
7. one value listed under two labels
8. two values sharing one alias

Never fatal, omp runs armed:

1. a value shorter than 4 characters — warning only
2. the same value twice under one label — warning, second copy ignored

## Aliases are derived, not stored

```text
<SECRET:GITHUB_TOKEN:1A2B3C4D>
tag           first 8 hex of sha256(label + NUL + value)
```

The alias is a pure function of the label and the value. The label is part of
the hash input, so two labels can carry the same value and each gets its own
alias. Identical values always produce the same alias, so a transcript is
masked once at the moment it is created and stays correct for the life of the
session. Decoding is unambiguous: the tag names the exact value.

## Configuration

File: `~/.omp/agent/secrets-obfuscator.yaml`. Override the path with the
`SECRETS_OBFUSCATOR_CONFIG` environment variable.

```yaml
mappings:
  GITHUB_TOKEN: ghp_realtokenvalue123456789
  DATABASE_PASSWORD:          # one label, every value it ever had
    - old_password_value_123
    - new_password_value_456
```

1. Create the file.
2. Add one entry per secret.
3. Restart omp.

Values are taken exactly as written, whatever YAML would resolve them to: an
unquoted `5550100` is the string `5550100` and `0042` keeps its leading zeros.
Numbers, phone numbers and account numbers need no quotes — quoting them is
also fine. Only `~`/`null` is read as "no value".

A rotated secret keeps its label and gains a value. Old sessions stay masked
with the old tag, new sessions use the new one, and each alias restores the
value it names.

A value does not have to be a whole secret. Configure a fragment and every
occurrence around it is masked:

```yaml
mappings:
  EMAIL_DOMAIN: "@example.com"
  API_HOST: api.example.com
```

```text
alice@example.com            alice<SECRET:EMAIL_DOMAIN:...>
https://api.example.com/v1   https://<SECRET:API_HOST:...>/v1
```

The text around the fragment stays readable. When two values overlap, the
longer one at that position wins.

The file holds real values. Keep it out of git.

## Install

The extension is listed in `~/.omp/agent/config.yml`:

```yaml
extensions:
  - d:/.ai/OMP/src/omp-extensions-public/secrets-obfuscator
```

List it last. `context` handlers run in load order, and the last registration of
a provider URL wins.

## Session sweep

Sessions recorded before the extension existed still hold real values. The sweep
walks a sessions tree and masks them in place.

```bash
bun src/cli.ts                    # dry run: report only
bun src/cli.ts --apply            # mask in place
bun src/cli.ts --root <dir|file>  # another tree, or one session file
bun src/cli.ts --config <file>    # another mapping file
```

| Flag | Default | Meaning |
|---|---|---|
| `--root` | `~/.omp/agent/sessions` | tree to walk, or one session file |
| `--config` | `~/.omp/agent/secrets-obfuscator.yaml` | mapping file |
| `--apply` | off | write changes; without it nothing is written |
| `--verbose` | off | log every file read |

A file that holds a secret gets one line. Files without a secret stay silent.

```text
C:\...\session.jsonl: Secrets found: <GITHUB_TOKEN> (2)
C:\...\session.jsonl: Secrets obfuscated: <GITHUB_TOKEN> (2)
```

Two kinds of file are reported but never written:

1. A session written in the last minute is flagged `live`. It may still be
   running, and rewriting it would drop the lines the agent writes next.
2. A file that cannot be opened for writing, for example a read-only file, is
   flagged `locked`.

```text
C:\...\session.jsonl: live, <GITHUB_TOKEN> (2) not maskable (written seconds ago)
C:\...\session.jsonl: locked, <GITHUB_TOKEN> (2) not masked (EACCES)
```

On Windows a running omp session is not held with an exclusive lock, so the
`live` window is what keeps a live session out of reach.

Files ending in `.jsonl`, `.json` or `.log` are masked. JSON lines are rewritten
field by field. Other lines keep their formatting. The sweep is idempotent: a
second run reports 0 changes.

## Test

```bash
bun tests/hooks.e2e.ts      # the four handlers, with the payloads omp sends
bun tests/breaker.e2e.ts    # fail-closed config handling, in subprocesses
bun tests/reload.e2e.ts     # config hot reload, real file watch
bun tests/sweep.e2e.ts      # session sweep: report, apply, locked file
```

The tests need no model and no network.

## Limits

1. Matching is exact and literal, including the JSON-escaped spelling of a value.
   Base64, URL-encoded or split values are not found.
2. The model still sees the alias, so it can mention or repeat it.
3. Aliases can collide with real text if a value is very short.
4. A secret that never appears in the transcript is never masked, because there is
   nothing to mask.
5. Short or common values can mask ordinary text. A value under 4 characters logs
   a warning at load.
6. The breaker replaces the global `fetch`. `Bun.fetch` is a read-only own
   property and cannot be replaced. omp reaches the provider through the global
   `fetch`, which is the call the breaker guards.
7. If the extension module itself fails to load, neither the hooks nor the breaker
   exist. Watch the guard line at startup: it names every armed label.