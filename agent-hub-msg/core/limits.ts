/**
 * Mail limits — module-level knobs set once by the adapter.
 *
 * Defaults keep behavior bounded without changing tool schemas. 0 disables a
 * numeric limit; redaction is on unless MSG_REDACT=off.
 */
export interface MailLimits {
	/** Max actionable frames per recipient inbox (0 = unlimited). */
	maxPending: number;
	/** Max body bytes after redaction (0 = unlimited). */
	maxBodyBytes: number;
	/** Suppress identical content to one recipient within this window (0 = off). */
	dedupeMs: number;
	/** Redact common credentials before storing. */
	redact: boolean;
}

export const DEFAULT_MAIL_LIMITS: MailLimits = {
	maxPending: 256,
	maxBodyBytes: 262_144,
	dedupeMs: 120_000,
	redact: true,
};

let limits: MailLimits = { ...DEFAULT_MAIL_LIMITS };

export function getMailLimits(): MailLimits {
	return { ...limits };
}

export function setMailLimits(next: Partial<MailLimits>): void {
	const merged = { ...limits };
	for (const key of Object.keys(next) as Array<keyof MailLimits>) {
		const value = next[key];
		if (value !== undefined && (typeof value !== "number" || Number.isFinite(value))) {
			(merged as any)[key] = value;
		}
	}
	limits = merged;
}

export function resetMailLimits(): void {
	limits = { ...DEFAULT_MAIL_LIMITS };
}
