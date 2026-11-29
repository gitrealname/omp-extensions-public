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

const TIMEZONE_ALIASES: Record<string, string> = {
	et: "America/New_York",
	"etc/et": "America/New_York",
	est: "America/New_York",
	edt: "America/New_York",
	"us/eastern": "America/New_York",
	"new york": "America/New_York",
};

/** Resolve common aliases to an IANA timezone. */
export function normalizeTimezone(raw: string | null | undefined): string {
	const value = typeof raw === "string" ? raw.trim() : "";
	if (!value) return "America/New_York";
	return TIMEZONE_ALIASES[value.toLowerCase()] ?? value;
}

export function isValidTimezone(raw: string | null | undefined): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: normalizeTimezone(raw) }).format();
		return true;
	} catch {
		return false;
	}
}

function compactIso(stamp: string): string {
	const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
	if (!match) return "";
	return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
}

/** Convert a compact UTC stamp to `MM/DD/YYYY HH:MM:SS` in the configured timezone. */
export function humanUtc(stamp: string | null | undefined, timezone: string | null | undefined): string {
	if (typeof stamp !== "string") return "";
	const iso = compactIso(stamp);
	if (!iso) return "";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	let zone = normalizeTimezone(timezone);
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: zone }).format();
	} catch {
		zone = "UTC";
	}
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	}).formatToParts(date);
	const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
	return `${part("month")}/${part("day")}/${part("year")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

/** First 8 hex characters of a compaction entry id. */
export function entryShortId(id: string | null | undefined): string {
	const hex = typeof id === "string" ? id.toLowerCase().replace(/[^0-9a-f]/g, "") : "";
	return (hex.slice(0, 8) || "00000000").padEnd(8, "0");
}

/** Calendar date in the configured timezone: YYYY-MM-DD. */
export function localDateUtc(stamp: string | null | undefined, timezone: string | null | undefined): string {
	if (typeof stamp !== "string") return "0000-00-00";
	const iso = compactIso(stamp);
	if (!iso) return "0000-00-00";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "0000-00-00";
	let zone = normalizeTimezone(timezone);
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: zone }).format();
	} catch {
		zone = "UTC";
	}
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(date);
	const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

export function pagePath(sessionId: string, timestamp: string, entryId: string, timezone: string): string {
	return `timeline/${localDateUtc(timestamp, timezone)}/${safeSessionId(sessionId)}/${timestamp}-${entryShortId(entryId)}.md`;
}

export function indexPath(): string {
	return "INDEX.md";
}

/** Extract the compact UTC stamp from a page path for chronological sorting. */
export function pathStamp(path: string): string {
	const match = /(\d{8}T\d{6}Z)-[0-9a-f]{8}\.md$/.exec(path);
	return match?.[1] ?? "";
}
