# agent-hub-msg — Design

Rationale and architecture. Operator-facing usage lives in [README](./README.md);
agent-facing rules live in [`agent-hub-msg-llm-instructions.md`](./agent-hub-msg-llm-instructions.md).

## Core doctrine: mechanism over prose

Every rule an agent must *think about* costs tokens on every injection and
compliance every turn. Every guard that code can enforce costs nothing. The
design rule: **a behavior gets rules text only when code cannot decide it**
(when to reply, pacing, judgment calls). Everything else is enforced in code
and teaches at the point of use — a refusal error, an envelope field, a
delivery-mode line — never in the standing rules.

## Components

| Module | Role |
|---|---|
| `core/mailbox.ts` | Storage: `inboxes/<sid>/mbox.jsonl` (frames) + `state.json` (cursor, read/answered ids). Unread views, batching input, `pendingFor` (reminder source), duplicate detection, thread-activity index. |
| `core/api.ts` | Agent-side tools (`msg_send/reply/read/inbox/who`). `buildFrame` is the single send-side guard chokepoint. |
| `core/deliver.ts` | Batching (`batchBySender`), envelope formatting (`formatBundle`), hop accounting, etiquette version stamp. |
| `core/session.ts` | `HubSession`: activation, delivery loop (fs.watch + poll), stale-thread split, reminders, instruction drift, roster dedupe. |
| `core/instructions.ts` | Rules file loading + hashing (drift detection). |
| `omp/main.ts` | Harness adapter: tools, slash commands (`/msg list|who`), session lifecycle. |

## Envelope anatomy

A delivered bundle is one prompt block:

```
# **2 mails from alice (578a8a)** *[agent mail v5 — reply via msg_reply(id: <the id>)]*                ← anchor (per bundle: bold count+sender, italic provenance stamp — v5 names the reply parameter after models blended msg_send's shape into msg_reply and dropped replies; the full rules live in the injected instructions block; STALE suffix rides this line when stale)
## subject *[id: … | re: … | reply: none — ack closes the thread]*                              ← frame line (per frame; subject or `(no subject)` placeholder; italic bracket = id is the reply address, re: thread root, reply: duty deviation)
<body — spliced in full; long bodies spooled but shown inline>                                   ← body
(broadcast to 3 agents: reply to the sender only, never all=true.)                              ← trailer — fan-out only; every other bundle ends at the last body
```

### The `reply:` bracket field

All reply-suppression signals are one structured field, present **only when
they deviate from the default** (absent = reply expected), like CC/BCC:

| Value | Meaning | Computed from |
|---|---|---|
| `none — ack closes the thread` | never reply; tool layer refuses anyway | `frame.ack` |
| `none — FYI` | read and move on | `isFyi(frame)` (subject starts `FYI:`) |
| `user-only — deep thread` | no auto-reply; explicit user ask overrides | `hops >= MAX_HOPS` (6) |

Rules text references the field once, not each case. New states can be added
without new rules (e.g. `reply: handled`).

Bundle-level delivery modes live in the anchor/trailer, not per frame:
`STALE` (anchor suffix) and broadcast ("reply to the sender only", trailer).

## Guard catalog

Every guard below is **invisible to the agent until the moment it matters**;
none has standing rules text beyond the one-line reference above.

| Guard | Mechanism | Surfacing |
|---|---|---|
| Ack-of-ack | `buildFrame` refuses any send/reply whose `inReplyTo` targets an ack frame — checked FIRST, at any depth | refusal error |
| Ack bypasses hop cap | acks skip `MAX_HOPS` refusal (terminal by construction — can't extend a chain); thread closure always reachable | silent; refusal error only for non-acks |
| Duplicate sends | `findDuplicateContent` at the send boundary: same (from, thread, subject, full body) within `MSG_DEDUPE_MS` (120 s) → not appended; `duplicateOf` remains the delivery-time backstop | one-line `suppressed duplicate` result |
| Bounded inbox | `pendingCount` (unread + delivered-unanswered, excluding closed/answered/cancelled/FYI/ack) ≥ `MSG_MAX_PENDING` (256) → refuse the send for that recipient | `inbox full (256 pending)` |
| Bounded body | body bytes after redaction > `MSG_MAX_BODY_BYTES` (256 KiB) → refuse before spooling | `body is N bytes — limit is M` |
| Send-side redaction | built-in bearer/API-key/private-key/password patterns replaced with `[REDACTED]` before storage; `MSG_REDACT=off` disables | silent; count in audit |
| Internal lifecycle | `delivered` (readIds), `answered`, `closed` (cold/stale/duplicate/reminder), `cancelled` (sender retracted); no new tool or field | only through existing views |
| Audit | metadata-only `audit.jsonl` for send/reply/deliver/answer/close/cancel/suppress/refuse | operator file |
| Sender retraction | `/msg cancel <id>` marks unread recipient copies cancelled; delivered copies are refused | user command |
| Stale threads | thread's latest activity (incl. delivered frames) older than `MSG_STALE_ACT_MS` (3 h) → delivered with `triggerTurn:false` + `STALE` anchor suffix; closed | envelope teaches at read time |
| Stale flood | >10 stale frames per tick → newest 10 inert + one digest line; rest closed | digest line |
| FYI reminders | `pendingFor` excludes FYI-subjected frames | silent |
| Acks in reminders | `pendingFor` excludes ack frames | silent |
| Loop protection | seen-id dedupe (never re-deliver) + 6-hop reply cap (acks exempt) | refusal error / `reply:` field |
| Roster churn | `/msg list` output hash-gated; unchanged roster not re-injected | "(unchanged)" |
| Instruction drift | rules file hashed each poll tick; change → one re-injection | silent |
| Context cost | no injection of any kind until first mail contact | silent |
| Reentrancy | `delivering` flag across activation round-trips; one bundle per tick | silent |
| Stale-sid reply | `replyMail` follows the sender alias's **current holder** when the frame's raw `from` sid is no longer the holder (fork handover: alias force-moved after the frame arrived); other thread members keep literal sids | `rerouted: <stale> (stale) → <new> — current holder of alias "…"` |
| Offline send | send/reply to a registered-but-offline sid appends a liveness note (mail still queues, email-style) | `<sid> registered but offline 5m+ — mail will wait for it to come back` |
| Send-shaped reply | `msg_reply` accepts `inReplyTo` as an alias for the required `id` (models blend msg_send's shape and omit `id`); missing both → guidance, never a dropped reply | guidance text |

## Delivery model

- Unread mail → dedupe filter → **stale split** (hot vs inert) → per-sender
  bundles → one hot bundle per tick (oldest first; fs.watch + fast-follow
  timers + 15 s poll). Stale frames deliver in the same tick, all at once,
  without waking.
- Same sender → one bundle; different senders → separate turns, oldest first.
- Reminders: delivered-but-unanswered mail re-injected after compaction and
  on restore; capped (`MSG_REMIND_MAX`, oldest first), ack/FYI exempt.
- Permanent storage: registry, mailboxes, aliases, spool files are never
  evicted; sessions keep their address across restarts.

## Why these defaults

- `MSG_STALE_ACT_MS` 3 h: a workday-scale freshness bound; short enough that
  overnight backlogs don't auto-start work, long enough that a working
  conversation never goes cold mid-thread. Hotness is per THREAD, so a
  long-lived thread stays hot while it has fresh activity.
- `MSG_DEDUPE_MS` 120 s: observed harness retries re-execute within seconds;
  2 min covers them without hiding genuine repeat requests.
- Hops cap 6: deep threads are flagged, not auto-replied; acks (closing
  signals) are exempt so threads can always be closed.
