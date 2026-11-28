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
	if (cfg.project) {
		args.workspace = cfg.workspace ?? "default";
		args.project = cfg.project;
	} else {
		args.session_id = record.session_id;
	}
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
		`| compacted_at | ${compactText(entry.timestamp)} |`,
		`| compacted_at_local | ${human ? `${human} (${cfg.timezone})` : "—"} |`,
		`| entry_id | ${entryId} |`,
		`| method | ${method} |`,
		`| tokens_before / after | ${tokensBefore} / ${tokensAfter} |`,
		`| git_head | ${gitHead(cwd)} |`,
		`| schema_version | 1 |`,
		`| content_sha256 | ${hash} |`,
		"",
		truncated,
	].join("\n");

	return {
		path: pagePath(alias, sessionId, timestamp, entryId),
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
