import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AiMemoryClient } from "./client";
import { type Config, pendingPath } from "./config";

export interface PendingRecord {
	tool: string;
	args: Record<string, unknown>;
	cwd: string;
	queuedAt: string;
}

function readRecords(path: string): PendingRecord[] {
	try {
		return readFileSync(path, "utf8")
			.split("\n")
			.filter(Boolean)
			.map(line => JSON.parse(line) as PendingRecord)
			.filter(r => r && typeof r.tool === "string" && r.args && typeof r.cwd === "string");
	} catch {
		return [];
	}
}

function writeRecords(path: string, records: PendingRecord[]): void {
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, records.map(r => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""), "utf8");
	renameSync(tmp, path);
}

export function enqueuePending(cfg: Config, record: Omit<PendingRecord, "queuedAt">, path = pendingPath()): void {
	if (!cfg.pending.enabled) return;
	try {
		mkdirSync(dirname(path), { recursive: true });
		const existing = readRecords(path);
		existing.push({ ...record, queuedAt: new Date().toISOString() });
		const capped = existing.slice(-cfg.pending.maxEntries);
		if (existsSync(path)) writeRecords(path, capped);
		else appendFileSync(path, capped.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8");
	} catch {
		// Pending writes must never break compaction.
	}
}

export async function flushPending(
	client: AiMemoryClient,
	cfg: Config,
	path = pendingPath(),
): Promise<{ delivered: number; pending: number }> {
	if (!cfg.pending.enabled) return { delivered: 0, pending: 0 };
	const records = readRecords(path);
	if (records.length === 0) return { delivered: 0, pending: 0 };
	const failed: PendingRecord[] = [];
	let delivered = 0;
	for (const record of records) {
		const result = await client.call(record.tool, record.args, record.cwd);
		if (result.ok) delivered++;
		else failed.push(record);
	}
	try {
		writeRecords(path, failed.slice(-cfg.pending.maxEntries));
	} catch {
		// Keep going: failed records stay in the file until the next attempt.
	}
	return { delivered, pending: failed.length };
}