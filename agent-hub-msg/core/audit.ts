/**
 * Append-only mail audit. Metadata only — never bodies, subjects, or spool
 * contents. A failed audit write must never block mail.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export function auditPath(root: string): string {
	return path.join(root, "audit.jsonl");
}

export function audit(root: string, event: string, fields: Record<string, unknown> = {}): void {
	try {
		fs.mkdirSync(root, { recursive: true });
		fs.appendFileSync(auditPath(root), `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`, "utf-8");
	} catch {
		// Audit is diagnostic: mail must still flow.
	}
}
