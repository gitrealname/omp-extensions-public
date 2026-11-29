/**
 * Redact common credentials before a mail body or subject is stored.
 *
 * This is a safety net, not a guarantee. It mirrors the built-in patterns
 * used by compaction-ai-memory-summaries so both public extensions share the
 * same send-side posture.
 */
const BUILTIN_REDACTIONS: Array<[RegExp, string | ((...args: any[]) => string)]> = [
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
	[/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, (_match, prefix: string) => `${prefix}[REDACTED]`],
	[/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED API KEY]"],
	[/\bghp_[A-Za-z0-9]{20,}/g, "[REDACTED TOKEN]"],
	[/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED TOKEN]"],
	[/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED ACCESS KEY]"],
	[/\b(password|passwd|pwd)\s*[=:]\s*(\S+)/gi, (_match, key: string) => `${key}=[REDACTED]`],
];

export interface RedactionResult {
	text: string;
	count: number;
}

export function redactSecrets(text: string): RedactionResult {
	let out = text;
	let count = 0;
	for (const [pattern, replacement] of BUILTIN_REDACTIONS) {
		out = out.replace(pattern, (...args: any[]) => {
			count++;
			return typeof replacement === "string" ? replacement : replacement(...args);
		});
	}
	return { text: out, count };
}
