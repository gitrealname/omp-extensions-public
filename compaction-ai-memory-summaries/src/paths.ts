export const ANONYMOUS = "_anonymous";
const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SESSION_RE = /^[A-Za-z0-9._-]{1,80}$/;

/** Lowercase, validate, and return an alias safe for a page path. */
export function normalizeAlias(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const alias = raw.trim().toLowerCase();
	if (!alias || !ALIAS_RE.test(alias)) return null;
	if (alias.includes("..")) return null;
	return alias;
}

export function safeSessionId(raw: string | null | undefined): string {
	const id = typeof raw === "string" ? raw.trim() : "";
	return SESSION_RE.test(id) ? id : "unknown-session";
}

/** Compact UTC stamp: 20261127T124501Z. Returns null for an unparseable timestamp. */
export function compactUtc(iso: string | null | undefined): string | null {
	if (typeof iso !== "string" || iso.length === 0) return null;
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return null;
	const p = (n: number, width = 2) => String(n).padStart(width, "0");
	return (
		`${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}T` +
		`${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`
	);
}

/** First 8 hex characters of a compaction entry id. */
export function entryShortId(id: string | null | undefined): string {
	const hex = typeof id === "string" ? id.toLowerCase().replace(/[^0-9a-f]/g, "") : "";
	return (hex.slice(0, 8) || "00000000").padEnd(8, "0");
}

export function pagePath(alias: string | null, sessionId: string, timestamp: string, entryId: string): string {
	const compartment = alias ?? ANONYMOUS;
	return `compactions/${compartment}/${safeSessionId(sessionId)}/${timestamp}-${entryShortId(entryId)}.md`;
}

export function indexPath(alias: string | null): string {
	return `compactions/${alias ?? ANONYMOUS}/INDEX.md`;
}

/** Extract the compact UTC stamp from a page path for chronological sorting. */
export function pathStamp(path: string): string {
	const match = /(\d{8}T\d{6}Z)-[0-9a-f]{8}\.md$/.exec(path);
	return match?.[1] ?? "";
}
