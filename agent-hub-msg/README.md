# agent-hub-msg

Email-style messaging between **independent** omp sessions. Each session keeps
its own context and model; any agent can address any other. Addresses are
**session ids** (stable across restart/restore); aliases are optional labels.
No tmux, no cloud, no shared process — mailboxes are plain files under
`~/.omp/agent/msg/`.

## Architecture

Two layers, so the mail fabric ports to any agent harness:

- **`core/`** — the library. Registry, mailboxes, addressing, batching,
  spooling, unanswered-mail tracking, the `HubSession` delivery loop,
  slash-command completions (`core/commands.ts`), and harness-neutral
  tool-shaped entry points (`core/api.ts`). Zero harness dependencies (only
  Node/Bun built-ins) — a CLI or another agent harness can use it as-is.
- **`omp/`** — the omp adapter: registers the `msg_*` tools and the `/msg`
  command, maps omp events onto `HubSession`, and adapts delivery to
  `pi.sendMessage`. ~250 lines; this is the only file to reimplement when
  porting.

## Install

Add to `~/.omp/agent/config.yml` **and** `~/.omp/agent/settings.json`:

```yaml
# config.yml
extensions:
  - D:/path/to/agent-hub-msg
```

```jsonc
// settings.json
{
  "extensions": ["D:/path/to/agent-hub-msg"]
}
```

Every session that should participate needs the extension registered. Sessions
register automatically on start/restore under their session id; set the
`MSG_ALIAS` env var to also give a session an alias.

## Zero context cost until first contact

The LLM knows nothing about messaging until:

- a **message arrives** (tools + instructions injected together with the mail), or
- the **user initiates**: `/msg` (or any of its subcommands), or any prompt
  containing "mail"/"msg" (e.g. *"mail <sid|alias> ask how it is doing"*), or
- a **reminder fires**: unanswered delivered mail is re-injected after
  compaction or on restore.
- Restored sessions that were instructed in a previous boot reactivate
  automatically (`instructed` flag).

## Commands

| Command | Effect |
|---|---|
| `/msg` | Activate mail tools; inject instructions once |
| `/msg instruct` | Force re-inject instructions (after compaction) |
| `/msg list` | Roster: **this session pinned on top, marked `* … — you`**, then aliased sessions (most recent first), then live, then the 5 most recent offline — the dormant tail collapses into `+N hidden`. `/msg list all` lists everything |
| `/msg alias <name>` | Set this session's alias. Taking an alias another session owns creates a contested alias (does not resolve) — the typo guard |
| `/msg alias <name> --force` | Handover: strip the alias from the old owner, set it here, and MOVE+MERGE that mailbox (frames dedupe by id; read/answered state unions; spooled bodies follow). Switch-then-merge order makes it crash-safe |
| `/msg clear` | Drop this session's alias |
| `/msg clear <id\|prefix\|alias>` | Drop ANOTHER session's alias — how old/dead sessions get cleaned up |
| `/msg cancel <id>` | Retract a message you sent **before** any recipient consumed it. Delivered copies cannot be retracted. Operator action; no agent tool |

Every `/msg` command guarantees activation (tools + instructions on first
contact); a doubled prefix (`/msg /msg list`) is tolerated. A flickering `pid`
in `/msg list` between snapshots means two frontends share one session id
(e.g. concurrent `-c`).

## Agent-side tools

- `msg_who` — your address + every registered session (online/offline derived from last-seen; offline 30d+ shows `stale`; entries are never evicted)
- `msg_send` — `to` (session id, unique prefix, alias, comma list, or one of the broadcast targets `"all"` / `"aliased"` / `"bare"`), `body`, optional `subject`, `inReplyTo`
- `msg_reply` — **by message id only**; recipients are derived from the thread (`all: true` = reply-all). The reply follows the sender alias's **current holder**: if the alias was force-moved to a newer session after the frame arrived (fork handover), the reply reroutes to the new holder (stale raw sid would silently swallow it) and the result says so. Replying to / sending to a registered-but-offline session appends a `registered but offline 5m+` note — mail still queues. `inReplyTo` is accepted as an alias for `id` (self-heals send-style calls that omit `id`).
- `msg_inbox` — subjects + previews (never full bodies; `msg_read` pulls those); unread only by default, `{ read: true, since, limit }` for history
- `msg_read` — full body of one message id

**Silence-closes etiquette (v6, extension-enforced):** there are no
acknowledgment messages. Answer when you have something to report; silence
means "received, nothing to add", and a read message without an answer closes
on its own. A mail-reminder fires **once** per message — the reminder marks
the reminded frames answered as it goes out, so the nudge never repeats
(answer now, or let the thread close in silence). Mail with subject starting
`FYI:` requests no reply and is exempt from reminders. The 6-hop reply cap
applies to all replies (terminal threads close in silence, not by ack);
`msg_reply` defaults to sender-only — `all: true` is for answers that
genuinely need every thread participant (rule 13).

**Corrections (v7, rule 16):** a sender that learns an already-sent mail is
wrong must fire a one-line hold into that thread **first** — `msg_reply` with
`inReplyTo` = the wrong mail's id — naming the wrong claim and saying a
corrected version follows. The research for that corrected version happens
**after** the hold, so the recipient stops acting on bad data immediately
instead of digging in the wrong direction. The corrected mail follows in the
same thread; silently sending it later, or hedging, is not a retraction.

**Unanswered-mail reminders:** mail delivered but never answered
(`answeredIds` in `state.json`) is re-injected after compaction and on
restore (`triggerTurn`) so an agent that forgot — e.g. context compacted
mid-task — wakes and answers. **One-shot per message**: reminding closes the
frames, so the same message never nags twice. `FYI:`-subjected frames are
exempt.

**Cold-start auto-close:** unread mail older than `MSG_COLD_START_MS`
(default 1 h) at a delivery tick — e.g. a restart after the agent was away —
is marked delivered+closed and **never injected**: a fresh session gets no
stale backlog dump. `MSG_COLD_START_MS=0` disables.

**Duplicate-send guard:** harness-level tool retries can re-execute a send
with a fresh id. Identical content (same sender, thread, subject, body)
within `MSG_DEDUPE_MS` (default 120 s) is suppressed **before it is
appended** — both unread copies never land. A suppressed duplicate never
re-anchors a turn. `MSG_DEDUPE_MS=0` disables.

**Bounded inbox and body:** a recipient with `MSG_MAX_PENDING` actionable
frames (default 256) refuses new mail with an explicit `inbox full` result;
a body over `MSG_MAX_BODY_BYTES` (default 256 KiB) is refused before spooling.
Closed, answered, cancelled, FYI, and legacy ack frames do not count toward
the cap. `0` disables either limit.

**Send-time redaction:** common credentials (bearer tokens, API-key prefixes,
private-key blocks, `password=` assignments) are replaced with `[REDACTED]`
before storage. `MSG_REDACT=off` disables. This is a safety net, not a
guarantee — peer mail is still untrusted data.

**Audit:** `audit.jsonl` records `send`, `reply`, `deliver`, `answer`,
`close`, `cancel`, `suppress`, and `refuse` metadata. It never stores bodies
or subjects. A failed audit write never blocks mail.

**Instruction drift:** the instructions file is hashed at every injection; a
changed file is re-injected on the next poll tick (no restart, no compaction
needed). Every delivered envelope opens with an anchor line —
`# **N mails from <sender>** *[agent mail v6 — reply via msg_reply(id: <the id>)]*` — the
full rules are NOT repeated per delivery (they are guaranteed in context:
first contact, post-compaction re-inject, drift refresh). The anchor names the
reply parameter: models repeatedly blended msg_send's shape into msg_reply
(id omitted, send-style keys passed), dropping replies — v5 makes the required
argument visible on every envelope.

**Stale threads are read, never acted on:** a thread whose latest activity
(including frames already delivered) is older than `MSG_STALE_ACT_MS`
(default 3 h) delivers **inert** — it lands in the transcript without
triggering a turn, the envelope marks it `STALE — reference only, do not act
unless the user asks**, and it is closed so it never resurfaces as a
reminder. The user's explicit ask ("act on the backlog") overrides. More
than 10 stale frames per tick collapse into one digest line. `0` disables.

Agent instructions live in [`agent-hub-msg-llm-instructions.md`](./agent-hub-msg-llm-instructions.md)
(user-editable, read fresh at every injection; `MSG_INSTRUCTIONS` overrides the path).

## Mechanics handled by the extension

- Incoming mail is delivered as a follow-up turn (`fs.watch` fast-path, 15 s
  poll as safety net); **same sender → one bundle**, different senders → one by
  one, oldest first.
- Bodies longer than **255 chars** (`MSG_INLINE_MAX`) are spooled to
  `files/<id>.md`; recipients get the full text inline — the LLM never reads
  those files. Bodies over `MSG_MAX_BODY_BYTES` are refused.
- Read cursor: unread-only views; consumed mail never resurfaces.
- Message state is internal: delivered, answered, closed without reply, or
  cancelled before delivery. Agents still use only the five existing tools.
- `/msg cancel <id>` retracts the sender's unread copies. Delivered copies
  cannot be retracted.
- `audit.jsonl` records metadata only; it never stores bodies or subjects.
- A full recipient inbox refuses new mail; it never silently drops it.
- Loop protection: seen-id dedupe + 6-hop reply cap (deep threads deliver with
  `reply: user-only — deep thread` in the header; terminal threads close in
  silence). A stray legacy `ack` param is dropped with an explanatory notice
  in the tool result — the mail still delivers.
- `"all"` reaches only currently-online sessions; direct mail to an offline
  session queues like real email.
- Registry entries, mailboxes, aliases, and spool files are **permanent** —
  a session restarted days later keeps its address, backlog, and aliases.

## Configuration (env)

| Variable | Default | Meaning |
|---|---|---|
| `MSG_INBOX_ROOT` | `~/.omp/agent/msg` | Mail root |
| `MSG_ALIAS` | – | Seed alias for this session |
| `MSG_POLL_MS` | `15000` | Mailbox poll interval |
| `MSG_KEEPALIVE_MS` | `60000` | Registry heartbeat |
| `MSG_INLINE_MAX` | `255` | Body chars before spooling to file |
| `MSG_REMIND` | on | `off` disables unanswered-mail reminders |
| `MSG_REMIND_MAX` | `5` | Max pending items in one reminder block |
| `MSG_REMIND_AGE_MS` | `1800000` | Reminder age floor — unanswered mail is nagged only after this age (silence by default). `0` = nag on next cycle |
| `MSG_DEDUPE_MS` | `120000` | Duplicate-send suppression window (0 = off) |
| `MSG_MAX_PENDING` | `256` | Actionable frames per recipient before sends are refused (0 = off) |
| `MSG_MAX_BODY_BYTES` | `262144` | Body bytes after redaction before a send is refused (0 = off) |
| `MSG_REDACT` | on | `off` disables send-time credential redaction |
| `MSG_COLD_START_MS` | `3600000` | Unread mail older than this at a delivery tick is auto-closed, never injected (0 = off) |
| `MSG_STALE_ACT_MS` | `10800000` | Thread-inactivity age before inert delivery (0 = off) |
| `MSG_INSTRUCTIONS` | `<ext>/agent-hub-msg-llm-instructions.md` | LLM instructions file path |
| `OMP_EXTENSION_DEBUG` | – | `1` enables debug logging |

## Testing

```bash
bun test                 # unit tests (mailbox, registry, batching, spooling,
                         # completions, reminder flow, ack suppression)
bun tests/e2e-rpc.ts     # two real omp --mode rpc sessions exchange mail end to end
```

The E2E driver verifies: sid-keyed registration with seeded aliases, alias
addressing, auto-injected turns, reply-by-id, spool round-trip (>255-char body
through `files/`), the instructed flags, all `/msg` subcommands (sent as raw
RPC prompts — extension commands execute locally, `agentInvoked: false`), the
doubled-prefix tolerance, and real compaction (project settings shrink
`compaction.keepRecentTokens`) proving the `session_compact` hook re-injects
instructions on a live session.

Note: `slash_proxy` cannot dispatch slash commands in RPC mode on omp
v18.10.4+ — upstream claims the stdin singleton **before** extension
discovery (`claimRpcInput()`), deliberately defeating stdin patches. The E2E
therefore drives `/msg` through the RPC `prompt` frame, which `session.prompt`
routes to extension commands natively. In TUI mode slash_proxy still works
(raw `process.stdin.push`).

## Inspecting without a session (CLI)

Read-only CLI over the same mail root — what you see is what agents see:

```bash
bun run cli/msg.ts who                    # registry: sid, pid, age, aliases, PENDING count
bun run cli/msg.ts inbox <sid|alias>      # every frame to that session (TOC)
bun run cli/msg.ts read <sid|alias> <id>  # full body of one frame
bun run cli/msg.ts pending <sid|alias>    # the reminder queue for that session
```

## Known limits (v2)

- Same machine only (registry carries a `machine` field for future transports)
- Answered/read flags are per-session (`state.json`); no read-receipts across sessions
- Retraction works only before delivery; an injected frame cannot be unsent
- No attachments — reference file paths in the body instead
- **The mail root is same-user writable**: sender identity is not authenticated, and
  message bodies are spliced verbatim (a body can forge header-like lines). Mitigations:
  bodies validated against a strict spool-path allowlist, sids/aliases format-checked,
  delivery attributed to "agent" (never "user"), untrusted-data wrapper + rule 10, ack
  clamp. Residual prompt-injection surface is inherent to plain-file mail between LLMs.
  Posture: single machine, single user — these controls target *confused* agents
  (prompt-injected repos) and accidents, not external attackers; no crypto.
- **Alias policy**: a contested alias (two sessions claim it) **fails resolution** —
  mail to it goes nowhere until the conflict is removed. There is deliberately no
  steal/`--force`: reassignment means remove the alias from the old session and re-add
  it on the new one (explicit act, inspectable in the registry).
- **Backlog drain**: cold threads (no activity past `MSG_STALE_ACT_MS`, default 3 h)
  deliver inert without waking the agent; >10 stale frames per tick collapse into one
  digest line. A weeks-old backlog costs one silent block, not a flood.
- **Sender identity is provenance, not authorship**: a frame's `from` field is
  unverified — a phantom frame once pre-empted a review gate here (an ack nobody
  intended closed the thread mid-review). Gates read the verdict message, never a
  receipt; treat content on merit regardless of provenance.
