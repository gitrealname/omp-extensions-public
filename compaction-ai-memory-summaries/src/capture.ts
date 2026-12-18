import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "./config";
import { compactUtc, humanUtc, pagePath } from "./paths";

export interface CompactionEntry {
	summary?: unknown;
	shortSummary?: unknown;
	id?: unknown;
	timestamp?: unknown;
	method?: unknown;
	tokensBefore?: unknown;
	tokensAfter?: unknown;
}

export interface PageRecord {
	path: string;
	title: string;
	kind: "compaction-summary";
	tags: string[];
	session_id: string;
	abstract: string;
	body: string;
	hash: string;
	alias: string | null;
	timestamp: string;
	entryId: string;
}

const BUILTIN_REDACTIONS: Array<[RegExp, string]> = [
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
	[/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1[REDACTED]"],
	[/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED API KEY]"],
	[/\bghp_[A-Za-z0-9]{20,}/g, "[REDACTED TOKEN]"],
	[/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED TOKEN]"],
	[/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED ACCESS KEY]"],
	[/\b(password|passwd|pwd)\s*[=:]\s*(\S+)/gi, "$1=[REDACTED]"],
];

function redact(text: string, extra: string[]): string {
	let out = text;
	for (const [pattern, replacement] of BUILTIN_REDACTIONS) out = out.replace(pattern, replacement);
	for (const source of extra) {
		try {
			out = out.replace(new RegExp(source, "g"), "[REDACTED]");
		} catch {
			// Invalid user pattern: skip it, never fail capture.
		}
	}
	return out;
}

function gitHead(cwd: string): string {
	try {
		let dir = cwd;
		for (let i = 0; i < 12; i++) {
			const dotGit = join(dir, ".git");
			if (existsSync(dotGit)) {
				const gitDir = statSync(dotGit).isDirectory() ? dotGit : readFileSync(dotGit, "utf8").replace(/^gitdir:\s*/, "").trim();
				const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
				if (head.startsWith("ref:")) {
					const ref = head.slice(4).trim();
					const direct = join(gitDir, ref);
					if (existsSync(direct)) return readFileSync(direct, "utf8").trim().slice(0, 12);
					const packed = join(gitDir, "packed-refs");
					if (existsSync(packed)) {
						const line = readFileSync(packed, "utf8")
							.split("\n")
							.find(l => l.endsWith(` ${ref}`));
						if (line) return line.split(" ")[0].slice(0, 12);
					}
				} else {
					return head.slice(0, 12);
				}
			}
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	} catch {
		// Provenance is best-effort.
	}
	return "—";
}

function compactText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function pageArgs(record: PageRecord, cfg: Config): Record<string, unknown> {
	const args: Record<string, unknown> = {
		path: record.path,
		title: record.title,
		kind: record.kind,
		tags: record.tags,
		abstract: record.abstract,
		body: record.body,
	};
	args.workspace = cfg.workspace ?? "default";
	args.project = record.alias ?? cfg.anonymousProject;
	return args;
}

export function buildRecord(
	entry: CompactionEntry,
	sessionId: string,
	alias: string | null,
	cwd: string,
	cfg: Config,
): PageRecord | null {
	const summary = compactText(entry.summary);
	if (!summary) return null;
	const timestamp = compactUtc(compactText(entry.timestamp));
	if (!timestamp) return null;
	const entryId = compactText(entry.id) || "unknown";
	const redacted = redact(summary, cfg.redactPatterns);
	const raw = Buffer.from(redacted, "utf8");
	const truncated =
		raw.length > cfg.maxBodyBytes
			? `${raw.subarray(0, cfg.maxBodyBytes).toString("utf8")}\n\n[truncated at ${cfg.maxBodyBytes} bytes]`
			: redacted;
	const hash = createHash("sha256").update(summary).digest("hex");
	const label = alias ? `alias:${alias}` : `session ${sessionId.slice(0, 8)}`;
	const human = humanUtc(timestamp, cfg.timezone);
	const stampLabel = human ? `${timestamp} (${human})` : timestamp;
	const abstract = redacted.replace(/\s+/g, " ").slice(0, 280);
	const method = compactText(entry.method) || "—";
	const tokensBefore = typeof entry.tokensBefore === "number" ? String(entry.tokensBefore) : "—";
	const tokensAfter = typeof entry.tokensAfter === "number" ? String(entry.tokensAfter) : "—";
	const body = [
		`# Compaction ${stampLabel} — ${label}`,
		"",
		"| Field | Value |",
		"|---|---|",
		`| session | ${sessionId} |`,
		`| alias | ${alias ?? "—"} |`,
		`| cwd | ${cwd || "—"} |`,
		`| compacted_at | ${compactText(entry.timestamp)} |`,
		`| compacted_at_local | ${human ? `${human} (${cfg.timezone})` : "—"} |`,
		`| entry_id | ${entryId} |`,
		`| method | ${method} |`,
		`| tokens_before / after | ${tokensBefore} / ${tokensAfter} |`,
		`| git_head | ${gitHead(cwd)} |`,
		`| schema_version | 2 |`,
		`| content_sha256 | ${hash} |`,
		"",
		truncated,
	].join("\n");

	return {
		path: pagePath(sessionId, timestamp, entryId, cfg.timezone),
		title: `Compaction ${stampLabel} — ${label}`,
		kind: "compaction-summary",
		tags: ["compaction", `session:${sessionId}`, ...(alias ? [`alias:${alias}`] : [])],
		session_id: sessionId,
		abstract,
		body,
		hash,
		alias,
		timestamp,
		entryId,
	};
}

/** Custom entry types for context-shake reductions; prefix match keeps future versions (shake-delta-v2, ...) covered. */
export const SHAKE_CUSTOM_TYPE_RE = /^shake(?:[-_.]|$)/i;

export interface ShakeEntry {
	type?: unknown;
	customType?: unknown;
	id?: unknown;
	timestamp?: unknown;
	data?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asFiniteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function isShakeEntry(entry: unknown): entry is ShakeEntry {
	const row = asRecord(entry);
	return !!row && row.type === "custom" && typeof row.customType === "string" && SHAKE_CUSTOM_TYPE_RE.test(row.customType);
}

/**
 * Shake entries not yet in `seen` that were created at/after `sinceMs`.
 * Entries older than `sinceMs` are added to `seen` so a fresh process never
 * backfills history; callers mark entries they handled by adding their id.
 */
export function newShakeEntriesFor(entries: readonly unknown[], seen: Set<string>, sinceMs: number): ShakeEntry[] {
	const fresh: ShakeEntry[] = [];
	for (const entry of entries) {
		if (!isShakeEntry(entry)) continue;
		const id = typeof entry.id === "string" ? entry.id : "";
		if (id && seen.has(id)) continue;
		const epoch = shakeEntryEpochMs(entry);
		if (Number.isFinite(epoch) && epoch < sinceMs) {
			if (id) seen.add(id);
			continue;
		}
		fresh.push(entry);
	}
	return fresh;
}

/** Epoch milliseconds of a shake entry: ISO timestamp first, then the delta's `at`. NaN when neither parses. */
export function shakeEntryEpochMs(entry: ShakeEntry): number {
	const fromTs = Date.parse(compactText(entry.timestamp));
	if (Number.isFinite(fromTs)) return fromTs;
	const at = asFiniteNumber(asRecord(entry.data)?.at);
	return at === null ? Number.NaN : at;
}

function shakeTimestamp(entry: ShakeEntry): string | null {
	const ts = compactText(entry.timestamp);
	if (ts && compactUtc(ts)) return ts;
	const at = asFiniteNumber(asRecord(entry.data)?.at);
	if (at !== null) {
		const iso = new Date(at).toISOString();
		if (compactUtc(iso)) return iso;
	}
	return null;
}

function shakeOpsDigest(ops: unknown): { total: number; summary: string } {
	if (!Array.isArray(ops)) return { total: 0, summary: "—" };
	const counts = new Map<string, number>();
	for (const raw of ops) {
		const op = asRecord(raw);
		if (!op) continue;
		const kind = compactText(op.kind) || "unknown";
		const level = compactText(op.level);
		const key = level ? `${kind}:${level}` : kind;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const summary =
		[...counts.entries()]
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.map(([key, count]) => `${key} ×${count}`)
			.join(", ") || "—";
	return { total: ops.length, summary };
}

/**
 * Record a context-shake (or spotlight) reduction as a compaction page.
 * OMP 19.7+ persists these as `custom` entries with a `shake-*` customType and
 * a `data.marker` describing the method, trigger and token counts.
 */
export function buildShakeRecord(
	entry: ShakeEntry,
	sessionId: string,
	alias: string | null,
	cwd: string,
	cfg: Config,
): PageRecord | null {
	const data = asRecord(entry.data) ?? {};
	const marker = asRecord(data.marker) ?? {};
	const rawTimestamp = shakeTimestamp(entry);
	const timestamp = rawTimestamp ? compactUtc(rawTimestamp) : null;
	if (!timestamp || !rawTimestamp) return null;
	const entryId = compactText(entry.id) || "unknown";
	const shakeType = compactText(entry.customType) || "shake";
	const method = compactText(marker.method) || (/spotlight/i.test(shakeType) ? "spotlight" : "shake");
	const trigger = compactText(marker.trigger) || "—";
	const tokensBefore = asFiniteNumber(marker.tokensBefore);
	const tokensAfter = asFiniteNumber(marker.tokensAfter);
	const tokensFreed = asFiniteNumber(marker.tokensFreed);
	const anchor = asRecord(data.anchor);
	const tokensRemoved = asFiniteNumber(anchor?.tokensRemoved);
	const ops = shakeOpsDigest(data.ops);
	const hash = createHash("sha256")
		.update(JSON.stringify({ customType: shakeType, marker, ops: data.ops ?? null, at: data.at ?? null }))
		.digest("hex");
	const label = alias ? `alias:${alias}` : `session ${sessionId.slice(0, 8)}`;
	const human = humanUtc(timestamp, cfg.timezone);
	const stampLabel = human ? `${timestamp} (${human})` : timestamp;
	const abstractParts = [
		`${method}${trigger !== "—" ? ` (${trigger})` : ""}`,
		`tokens ${tokensBefore ?? "—"} → ${tokensAfter ?? "—"}${tokensFreed !== null ? ` (freed ${tokensFreed})` : ""}`,
	];
	if (ops.total > 0) abstractParts.push(`${ops.total} ops: ${ops.summary}`);
	const abstract = abstractParts.join("; ").slice(0, 280);
	const body = [
		`# Compaction ${stampLabel} — ${label}`,
		"",
		"| Field | Value |",
		"|---|---|",
		`| session | ${sessionId} |`,
		`| alias | ${alias ?? "—"} |`,
		`| cwd | ${cwd || "—"} |`,
		`| compacted_at | ${rawTimestamp} |`,
		`| compacted_at_local | ${human ? `${human} (${cfg.timezone})` : "—"} |`,
		`| entry_id | ${entryId} |`,
		`| method | ${method} |`,
		`| shake_type | ${shakeType} |`,
		`| trigger | ${trigger} |`,
		`| tokens_before / after | ${tokensBefore ?? "—"} / ${tokensAfter ?? "—"} |`,
		`| tokens_freed | ${tokensFreed ?? tokensRemoved ?? "—"} |`,
		`| ops | ${ops.total}${ops.total ? ` (${ops.summary})` : ""} |`,
		`| git_head | ${gitHead(cwd)} |`,
		`| schema_version | 2 |`,
		`| content_sha256 | ${hash} |`,
		"",
		`Context reduction (${method}, no narrative summary): ${abstract}`,
	].join("\n");

	return {
		path: pagePath(sessionId, timestamp, entryId, cfg.timezone),
		title: `Compaction ${stampLabel} — ${label}`,
		kind: "compaction-summary",
		tags: ["compaction", `session:${sessionId}`, ...(alias ? [`alias:${alias}`] : []), "context-shake"],
		session_id: sessionId,
		abstract,
		body,
		hash,
		alias,
		timestamp,
		entryId,
	};
}
