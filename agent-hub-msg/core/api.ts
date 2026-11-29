/**
 * agent-hub-msg core — harness-neutral API surface.
 *
 * Tool-shaped entry points shared by every adapter (omp today, other agents
 * later) and by a future CLI. Each function returns a `{ text, details? }`
 * result meant to surface verbatim to the calling LLM (or CLI stdout) and
 * throws on user-visible errors. No harness imports here.
 */
import { audit } from "./audit";
import { MAX_HOPS, nextHops } from "./deliver";
import { loadInstructions } from "./instructions";
import { getMailLimits } from "./limits";
import {
	allForMe,
	deliverMail,
	findDuplicateContent,
	INLINE_MAX,
	markAnswered,
	markCancelled,
	markRead,
	pendingCount,
	pendingFor,
	readMailbox,
	readState,
	resolveBody,
	spoolBody,
	unreadFor,
	windowFrames,
	type MailFrame,
} from "./mailbox";
import { redactSecrets } from "./redact";
import { addAlias, clearAlias, expandTo, forceAlias, listSessions, REGISTRY_STALE_AFTER_MS, resolveAddress, setInstructed } from "./registry";
import { mergeMailbox } from "./mailbox";
import { Snowflake } from "./id";

/** The calling session's identity. */
export interface Me {
	sid: string;
	alias?: string;
}

export interface ToolResult {
	text: string;
	details?: Record<string, unknown>;
}

// ── Shared helpers ───────────────────────────────────────────────────────────

export function relativeAge(ts: number, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - ts) / 1000));
	if (s < 60) return "just now";
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.round(m / 60);
	if (h < 48) return `${h}h ago`;
	return `${Math.round(h / 24)}d ago`;
}

/** Render a session id as a human name: alias preferred, self as "you". */
export function describe(root: string, sid: string, me: string): string {
	if (sid === me) return "you";
	const row = listSessions(root).find(r => r.sid === sid);
	return row && row.entry.aliases.length > 0 ? `${row.entry.aliases[0]} (${sid.slice(-6)})` : sid;
}

function describeList(root: string, sids: string[], me: string): string {
	return sids.map(s => describe(root, s, me)).join(", ");
}

/** Registry view of a session's aliases + instructed flag. */
export function myself(root: string, sid: string): { aliases: string[]; instructed: boolean; instructionsHash?: string } {
	const row = listSessions(root).find(r => r.sid === sid);
	return {
		aliases: row?.entry.aliases ?? [],
		instructed: row?.entry.instructed ?? false,
		instructionsHash: row?.entry.instructionsHash,
	};
}

function findFrame(root: string, sid: string, id: string): MailFrame | undefined {
	if (readState(root, sid).cancelledIds.includes(id)) return undefined;
	return readMailbox(root, sid).frames.find(f => f.id === id);
}

interface PreparedMail {
	body: string;
	subject?: string;
	redactions: number;
	bytes: number;
}

/** Redact credentials before size checks, dedupe, or spooling. */
function prepareMail(body: string, subject: string | undefined): PreparedMail {
	const limits = getMailLimits();
	let redactions = 0;
	if (limits.redact) {
		const bodyResult = redactSecrets(body);
		body = bodyResult.text;
		redactions += bodyResult.count;
		if (subject !== undefined) {
			const subjectResult = redactSecrets(subject);
			subject = subjectResult.text;
			redactions += subjectResult.count;
		}
	}
	return { body, subject, redactions, bytes: Buffer.byteLength(body, "utf8") };
}

function bodyTooLarge(prepared: PreparedMail): boolean {
	const max = getMailLimits().maxBodyBytes;
	return max > 0 && prepared.bytes > max;
}

function buildFrame(
	root: string,
	me: Me,
	to: string[],
	prepared: PreparedMail,
	inReplyTo: string | undefined,
	// v6 dropped acks — a stray `ack` key from an older agent's muscle memory
	// is dropped silently here; senders surface the notice themselves (the
	// ToolResult text explains it, so a failing call can never strand mail).
	legacy?: Record<string, unknown>,
): { frame: MailFrame; notices: string[] } {
	const notices: string[] = [];
	if (legacy && "ack" in legacy && legacy.ack !== undefined) {
		notices.push(
			"ignored ack: acknowledgment messages were removed in etiquette v6 — the message was sent WITHOUT it; silence is the receipt (do not retry, do not re-send)",
		);
	}
	const parent = inReplyTo ? findFrame(root, me.sid, inReplyTo) : undefined;
	if (inReplyTo && !parent) throw new Error(`message ${inReplyTo} not in this mailbox — reply only to mail you received`);
	const hops = nextHops(parent);
	if (hops > MAX_HOPS) throw new Error(`thread depth ${hops} exceeds the ${MAX_HOPS}-hop reply cap — answer via a new thread (msg_send with a fresh subject); silence closes the old one`);
	const id = Snowflake.next();
	const spooled = spoolBody(root, id, prepared.body);
	const frame: MailFrame = {
		id,
		ts: new Date().toISOString(),
		from: me.sid,
		...(me.alias ? { fromAlias: me.alias } : {}),
		to,
		body: spooled.body,
		...(spooled.bodyFile ? { bodyFile: spooled.bodyFile } : {}),
		...(prepared.subject ? { subject: prepared.subject } : {}),
		...(inReplyTo ? { inReplyTo } : {}),
		hops,
	};
	return { frame, notices };
}

// ── Tool-shaped entry points ─────────────────────────────────────────────────

export function sendMail(
	root: string,
	me: Me,
	params: { to: string; body: string; subject?: string; inReplyTo?: string },
): ToolResult {
	const limits = getMailLimits();
	const prepared = prepareMail(params.body, params.subject);
	if (bodyTooLarge(prepared)) {
		audit(root, "refuse", { op: "send", from: me.sid, reason: "body_too_large", bytes: prepared.bytes });
		return {
			text: `not sent: body is ${prepared.bytes} bytes — limit is ${limits.maxBodyBytes} bytes`,
			details: { refused: "body_too_large", bytes: prepared.bytes },
		};
	}
	const { to, skipped } = expandTo(root, params.to, me.sid);
	const delivered: string[] = [];
	const duplicates: string[] = [];
	const full: string[] = [];
	const eligible: string[] = [];
	for (const rcpt of to) {
		if (findDuplicateContent(root, rcpt, me.sid, prepared.subject, params.inReplyTo, prepared.body, limits.dedupeMs)) {
			duplicates.push(rcpt);
			continue;
		}
		if (limits.maxPending > 0 && pendingCount(root, rcpt) >= limits.maxPending) {
			full.push(rcpt);
			continue;
		}
		eligible.push(rcpt);
	}
	const notices: string[] = [];
	if (eligible.length > 0) {
		const { frame, notices: frameNotices } = buildFrame(root, me, eligible, prepared, params.inReplyTo, params);
		for (const rcpt of eligible) deliverMail(root, rcpt, frame);
		delivered.push(...eligible);
		notices.push(...frameNotices);
		audit(root, "send", {
			id: frame.id,
			from: me.sid,
			to: eligible,
			bytes: prepared.bytes,
			redactions: prepared.redactions,
		});
		// A fresh send referencing an id counts as answering that message.
		if (params.inReplyTo) markAnswered(root, me.sid, [params.inReplyTo]);
	}
	for (const rcpt of duplicates) audit(root, "suppress", { op: "send", from: me.sid, to: rcpt, reason: "duplicate" });
	for (const rcpt of full) audit(root, "refuse", { op: "send", from: me.sid, to: rcpt, reason: "inbox_full", pending: limits.maxPending });
	const parts = [
		delivered.length > 0 ? `sent to: ${describeList(root, delivered, me.sid)}` : "not delivered",
		...skipped.map(s => `skipped ${s.key}: ${s.reason}`),
		...duplicates.map(s => `suppressed duplicate to ${describe(root, s, me.sid)} — same content sent moments ago`),
		...full.map(s => `skipped ${describe(root, s, me.sid)}: inbox full (${limits.maxPending} pending)`),
		...notices,
	];
	if (delivered.length > 0) {
		// A direct key can address a dormant-but-registered session (mail
		// queues, email-style) — say so, so a silent dead-sid send is at
		// least visible to the sender.
		const snapshot = listSessions(root);
		const offline = delivered
			.map(t => ({ sid: t, row: snapshot.find(r => r.sid === t) }))
			.filter(x => x.row && !x.row.live)
			.map(x => `${x.sid} registered but offline 5m+ — mail will wait for it to come back`);
		parts.push(...offline);
	}
	return { text: parts.join("; "), details: { delivered, skipped, duplicates, full } };
}

export function replyMail(
	root: string,
	me: Me,
	params: { id: string; body: string; all?: boolean },
): ToolResult {
	const original = findFrame(root, me.sid, params.id);
	if (!original || original.from === me.sid) {
		return { text: `message ${params.id} not found in this mailbox` };
	}
	// Recipients: sender only by default; all=true fans out to the whole
	// original thread (sender + other recipients minus me). Etiquette rule 13:
	// reply-all is for answers that genuinely need every thread participant —
	// thread-closers and one-line receipts stay sender-only.
	const to = params.all
		? [...new Set([original.from, ...original.to])].filter(a => a !== me.sid && a !== "all")
		: [original.from];
	if (to.length === 0) return { text: "no recipients left to reply to" };
	// Alias-first addressing: the sender may have force-moved its alias to a
	// NEW session since this frame arrived (the classic fork handover) — the
	// frame's raw `from` sid is then a stale address that silently swallows
	// the reply. Follow the alias's CURRENT holder when one exists and
	// differs; only reply-all keeps the original thread members as-is.
	const rerouted: string[] = [];
	// Compute the alias holder once — reply-all dedupes to [from, ...others],
	// but only the sender-slot target follows the alias; other members keep
	// their literal sids.
	const fromAlias = original.fromAlias;
	const aliasHolder = fromAlias
		? listSessions(root).find(r => r.entry.aliases.includes(fromAlias))
		: undefined;
	const resolvedTo = to.map(target => {
		if (target === original.from && aliasHolder && aliasHolder.sid !== original.from) {
			rerouted.push(`${original.from} (stale) → ${aliasHolder.sid} — current holder of alias "${fromAlias}"`);
			return aliasHolder.sid;
		}
		return target;
	});
	const limits = getMailLimits();
	const prepared = prepareMail(params.body, original.subject);
	if (bodyTooLarge(prepared)) {
		audit(root, "refuse", { op: "reply", from: me.sid, re: params.id, reason: "body_too_large", bytes: prepared.bytes });
		return {
			text: `not sent: body is ${prepared.bytes} bytes — limit is ${limits.maxBodyBytes} bytes`,
			details: { refused: "body_too_large", bytes: prepared.bytes },
		};
	}
	const duplicates: string[] = [];
	const eligible: string[] = [];
	for (const rcpt of resolvedTo) {
		if (findDuplicateContent(root, rcpt, me.sid, prepared.subject, params.id, prepared.body, limits.dedupeMs)) {
			duplicates.push(rcpt);
		} else {
			eligible.push(rcpt);
		}
	}
	const full = eligible.filter(rcpt => limits.maxPending > 0 && pendingCount(root, rcpt) >= limits.maxPending);
	if (full.length > 0) {
		for (const rcpt of full) audit(root, "refuse", { op: "reply", from: me.sid, to: rcpt, reason: "inbox_full" });
		return {
			text: `not sent: ${describeList(root, full, me.sid)} inbox full (${limits.maxPending} pending)`,
			details: { full },
		};
	}
	if (eligible.length === 0) {
		for (const rcpt of duplicates) audit(root, "suppress", { op: "reply", from: me.sid, to: rcpt, reason: "duplicate" });
		markAnswered(root, me.sid, [params.id]);
		return {
			text: `suppressed duplicate reply to ${describeList(root, duplicates, me.sid)} — same content sent moments ago`,
			details: { to: [], duplicates },
		};
	}
	const { frame, notices: frameNotices } = buildFrame(root, me, eligible, prepared, params.id, params);
	for (const rcpt of eligible) deliverMail(root, rcpt, frame);
	audit(root, "reply", {
		id: frame.id,
		from: me.sid,
		to: eligible,
		re: params.id,
		bytes: prepared.bytes,
		redactions: prepared.redactions,
	});
	for (const rcpt of duplicates) audit(root, "suppress", { op: "reply", from: me.sid, to: rcpt, reason: "duplicate" });
	markAnswered(root, me.sid, [params.id]);
	const snapshot = listSessions(root);
	const liveness = eligible
		.map(t => ({ sid: t, row: snapshot.find(r => r.sid === t) }))
		.filter(x => x.row && !x.row.live)
		.map(x => `${x.sid} registered but offline 5m+ — mail will wait for it to come back`);
	const parts = [
		`replied to ${describeList(root, eligible, me.sid)}${params.all ? ` (all: ${describeList(root, eligible, me.sid)})` : ""}`,
		...duplicates.map(s => `suppressed duplicate to ${describe(root, s, me.sid)}`),
		...rerouted.map(r => `rerouted: ${r}`),
		...liveness,
		...frameNotices,
	];
	return {
		text: parts.join("; "),
		details: { to: eligible, duplicates, ...(rerouted.length > 0 ? { rerouted } : {}) },
	};
}

/** Retract a message the caller sent, before any recipient consumed it. */
export function cancelSentMail(root: string, fromSid: string, id: string): ToolResult {
	const cancelled: string[] = [];
	const delivered: string[] = [];
	for (const row of listSessions(root)) {
		if (row.sid === fromSid) continue;
		const { frames, indexById } = readMailbox(root, row.sid);
		const frame = frames.find(f => f.id === id && f.from === fromSid);
		if (!frame) continue;
		const state = readState(root, row.sid);
		if (state.cancelledIds.includes(id)) continue;
		const index = indexById.get(id);
		if (state.readIds.includes(id) || (index !== undefined && index < state.deliveredUpTo)) {
			delivered.push(row.sid);
			continue;
		}
		markCancelled(root, row.sid, [id]);
		cancelled.push(row.sid);
	}
	if (cancelled.length === 0 && delivered.length === 0) {
		return { text: `message ${id} not found in any recipient mailbox`, details: { cancelled, delivered } };
	}
	const parts = [
		cancelled.length > 0 ? `cancelled ${id} before delivery to ${describeList(root, cancelled, fromSid)}` : `nothing to cancel for ${id}`,
		...delivered.map(s => `already delivered to ${describe(root, s, fromSid)} — cannot retract`),
	];
	audit(root, "cancel_request", { id, from: fromSid, cancelled, delivered });
	return { text: parts.join("; "), details: { cancelled, delivered } };
}

export function listInbox(
	root: string,
	sid: string,
	params: { read?: boolean; since?: string | number; limit?: number },
): ToolResult {
	let sinceMs: number | undefined;
	if (params.since !== undefined) {
		sinceMs = typeof params.since === "number" ? params.since : Date.parse(params.since);
		if (!Number.isFinite(sinceMs)) {
			return { text: `invalid since "${params.since}" — use an ISO date or epoch ms` };
		}
	}
	const limit = Math.min(Math.max(1, Math.round(params.limit ?? 50)), 500);
	const readIds = new Set(readState(root, sid).readIds);
	const frames = params.read ? allForMe(root, sid, sid, sinceMs) : unreadFor(root, sid, sid, sinceMs);
	const shown = params.read ? frames : frames.filter(f => !readIds.has(f.id));
	const { selected, total } = windowFrames(shown, undefined, limit);
	if (selected.length === 0) {
		const readCount = frames.length - shown.length;
		return {
			text:
				readCount > 0
					? `no unread mail — ${readCount} message(s) already delivered into this conversation; call msg_inbox with read:true to list them`
					: "inbox empty",
		};
	}
	const lines = selected.map(f => {
		const preview = f.body.length > 80 ? `${f.body.slice(0, 80)}…` : f.body;
		return `${f.id} ${f.ts} from=${describe(root, f.from, sid)}${f.inReplyTo ? ` re=${f.inReplyTo.slice(-8)}` : ""} | ${f.subject ?? ""} | ${preview.replace(/\n/g, " ")}`;
	});
	if (total > selected.length) {
		lines.push(`(${total - selected.length} older message(s) not shown — narrow with since, or raise limit up to 500)`);
	}
	return { text: lines.join("\n"), details: { count: selected.length, total } };
}

export function readMail(root: string, sid: string, id: string): ToolResult {
	const frame = findFrame(root, sid, id);
	if (!frame || frame.from === sid) return { text: `message ${id} not found in this mailbox` };
	markRead(root, sid, frame.id);
	return { text: `[from ${describe(root, frame.from, sid)}]\n${resolveBody(root, frame)}` };
}


// ── Roster rendering (shared by /msg list and msg_who) ─────────────────────

/** Offline entries shown before the "+N dormant hidden" summary line. */
export const ROSTER_OFFLINE_SHOWN = 5;

/**
 * One compact, scannable roster:
 *   the caller's own row first, marked `* … — you` when `includeViewer` is set
 *   (otherwise `viewerSid` is excluded entirely),
 *   then aliased sessions (most recent activity first),
 *   then non-aliased live (most recent first),
 *   then offline — capped at ROSTER_OFFLINE_SHOWN, the rest collapses into a
 *   single "+N dormant hidden" line. `full=true` lists everything (escape
 *   hatch: /msg list all).
 */
export function formatRoster(
	root: string,
	opts: {
		viewerSid?: string;
		/** Keep the caller's own row, pinned on top and marked with `*`. */
		includeViewer?: boolean;
		full?: boolean;
		showPid?: boolean;
		header?: string;
	} = {},
): string {
	const now = Date.now();
	const all = listSessions(root, now);
	const mine = opts.viewerSid ? all.find(r => r.sid === opts.viewerSid) : undefined;
	const sessions = all.filter(r => !opts.viewerSid || r.sid !== opts.viewerSid);
	const row = (r: (typeof sessions)[number]): string => {
		const { entry, live } = r;
		const status = live
			? ""
			: now - entry.lastSeen > REGISTRY_STALE_AFTER_MS
				? " (stale — offline 30d+)"
				: " (offline — mail will wait)";
		const aliases = entry.aliases.length > 0 ? ` [${entry.aliases.join(", ")}]` : "";
		const pid = opts.showPid && entry.pid !== undefined ? ` pid ${entry.pid}` : "";
		return `${r.sid}${pid} ${relativeAge(entry.lastSeen, now)}${aliases} (${entry.cwd})${status}`;
	};
	const byRecency = (a: (typeof sessions)[number], b: (typeof sessions)[number]) => b.entry.lastSeen - a.entry.lastSeen;
	const aliased = sessions.filter(r => r.entry.aliases.length > 0).sort(byRecency);
	const liveBare = sessions.filter(r => r.entry.aliases.length === 0 && r.live).sort(byRecency);
	const offline = sessions.filter(r => r.entry.aliases.length === 0 && !r.live).sort(byRecency);
	const rows: string[] = [];
	if (mine && opts.includeViewer) rows.push(`* ${row(mine)} — you`);
	rows.push(...[...aliased, ...liveBare].map(row));
	const shownOffline = opts.full ? offline : offline.slice(0, ROSTER_OFFLINE_SHOWN);
	for (const r of shownOffline) rows.push(row(r));
	const hidden = offline.length - shownOffline.length;
	if (hidden > 0) rows.push(`+ ${hidden} dormant (offline) hidden — /msg list all to see every session`);
	const header = opts.header ?? "registered agent sessions:";
	return `${header}\n${rows.join("\n") || "(none)"}`;
}

export function whoami(root: string, sid: string): ToolResult {
	const mine = myself(root, sid);
	const myAliases = mine.aliases.length > 0 ? ` [${mine.aliases.join(", ")}]` : "";
	return { text: `you are: ${sid}${myAliases}\n${formatRoster(root, { viewerSid: sid })}` };
}

/** /msg alias <name> — set a user alias on this session. With force=true, take
 *  the alias away from another session and move+merge that mailbox here. */
export function setUserAlias(root: string, sid: string, name: string, force = false): ToolResult {
	if (force) {
		const moved = forceAlias(root, sid, name);
		let text = `aliases: ${moved.aliases.join(", ")}`;
		if (moved.movedFrom) {
			const r = mergeMailbox(root, moved.movedFrom, sid);
			text += ` — moved from ${moved.movedFrom} (${r.moved} frame(s) moved, ${r.skipped} duplicate(s) skipped); its pending mail is now yours`;
		}
		return { text, details: { movedFrom: moved.movedFrom } };
	}
	const res = addAlias(root, sid, name);
	return {
		text: res.conflict
			? `${res.conflict} — your aliases: ${res.aliases.join(", ")} (use /msg alias ${name} --force to take it over)`
			: `aliases: ${res.aliases.join(", ")}`,
		details: { conflict: res.conflict },
	};
}

/** /msg clear [<session-id|prefix|alias>] — drop a session's alias. Bare form
 *  clears MY alias; with a target it clears ANOTHER session's — old/dead
 *  sessions must be cleanable without booting them. */
export function clearUserAlias(root: string, sid: string, target?: string): ToolResult {
	if (!target || target.trim() === sid) return clearMine(root, sid);
	const res = resolveAddress(root, target, Date.now());
	if (res.error || !res.address) return { text: res.error ?? `no such agent "${target}"` };
	const other = res.address.sid;
	if (other === sid) return clearMine(root, sid);
	const before = res.address.entry.aliases;
	const out = clearAlias(root, other);
	return {
		text: out.aliases.length
			? `${other}: aliases now ${out.aliases.join(", ")}`
			: `${other}: alias cleared (was ${before.join(", ") || "none"}) — addressed by session id only`,
		details: { cleared: other },
	};
}

function clearMine(root: string, sid: string): ToolResult {
	const res = clearAlias(root, sid);
	return { text: res.aliases.length ? `aliases: ${res.aliases.join(", ")}` : "alias cleared — addressed by session id only" };
}

/** Instructions text for a session (fresh read; leading H1 stripped). */
export function instructionsText(extensionDir: string): string {
	return loadInstructions(extensionDir);
}

/** Record that instructions were injected into this session's context. */
export function markInstructed(root: string, sid: string, instructionsHash?: string): void {
	setInstructed(root, sid, true, Date.now(), instructionsHash);
}

/**
 * Reminder block for delivered-but-unanswered mail, oldest first. Single
 * item → full body spliced; several → headers + previews (msg_read for full
 * text). Returns null when nothing is pending.
 */
/** Default reminder age floor: 30 min of silence = nothing to report. */
export const REMIND_AGE_MS_DEFAULT = 1800000;

export function pendingReminder(root: string, sid: string, max = 5, minAgeMs = 1800000): ToolResult | null {
	const pending = pendingFor(root, sid, sid)
		// Silence-by-default etiquette: a fresh unanswered message may simply
		// need no answer — only nag after the age floor, so short-lived
		// silence is never interrupted, but genuinely dropped/forgotten mail
		// still resurfaces. 0 disables the floor.
		.filter(f => minAgeMs <= 0 || Date.now() - Date.parse(f.ts) >= minAgeMs);
	if (pending.length === 0) return null;
	const selected = pending.slice(0, max);
	const lines: string[] = [
		`Mail reminder — ${pending.length === 1 ? "1 message" : `${pending.length} messages`} delivered earlier ${pending.length > selected.length ? `(showing ${selected.length} oldest) ` : ""}without an answer:`,
		"",
	];
	for (const frame of selected) {
		const from = describe(root, frame.from, sid);
		const subject = frame.subject ? ` — ${frame.subject}` : "";
		lines.push(`[mail from ${from}${subject} | id: ${frame.id}]`);
		if (selected.length === 1) lines.push(resolveBody(root, frame).trimEnd());
		else lines.push(`  ${frame.body.replace(/\n/g, " ").slice(0, 120)}${frame.body.length > 120 ? "…" : ""} (msg_read for full text)`);
		lines.push("");
	}
	lines.push(
		"These were delivered into this conversation before and still have no answer — answer now (msg_reply), or let them close in silence: after this one-time reminder they will not resurface. Nothing pending can simply be dropped.",
	);
	return { text: lines.join("\n").trim(), details: { count: pending.length, ids: pending.map(f => f.id) } };
}

export { INLINE_MAX };
