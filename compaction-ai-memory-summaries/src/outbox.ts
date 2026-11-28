import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AiMemoryClient } from "./client";
import { type Config, outboxPath } from "./config";

export interface OutboxRecord {
	tool: string;
	args: Record<string, unknown>;
	cwd: string;
	queuedAt: string;
}

function readRecords(path: string): OutboxRecord[] {
	try {
		return readFileSync(path, "utf8")
			.split("\n")
			.filter(Boolean)
			.map(line => JSON.parse(line) as OutboxRecord)
			.filter(r => r && typeof r.tool === "string" && r.args && typeof r.cwd === "string");
	} catch {
		return [];
	}
}

function writeRecords(path: string, records: OutboxRecord[]): void {
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, records.map(r => JSON.stringify(r)).join("\n") + (records.length ? "\n" : ""), "utf8");
	renameSync(tmp, path);
}

export function enqueueOutbox(cfg: Config, record: Omit<OutboxRecord, "queuedAt">, path = outboxPath()): void {
	if (!cfg.outbox.enabled) return;
	try {
		mkdirSync(dirname(path), { recursive: true });
		const existing = readRecords(path);
		existing.push({ ...record, queuedAt: new Date().toISOString() });
		const capped = existing.slice(-cfg.outbox.maxEntries);
		if (existsSync(path)) writeRecords(path, capped);
		else appendFileSync(path, capped.map(r => JSON.stringify(r)).join("\n") + "\n", "utf8");
	} catch {
		// The outbox must never break compaction.
	}
}

export async function flushOutbox(
	client: AiMemoryClient,
	cfg: Config,
	path = outboxPath(),
): Promise<{ delivered: number; pending: number }> {
	if (!cfg.outbox.enabled) return { delivered: 0, pending: 0 };
	const records = readRecords(path);
	if (records.length === 0) return { delivered: 0, pending: 0 };
	const failed: OutboxRecord[] = [];
	let delivered = 0;
	for (const record of records) {
		const result = await client.call(record.tool, record.args, record.cwd);
		if (result.ok) delivered++;
		else failed.push(record);
	}
	try {
		writeRecords(path, failed.slice(-cfg.outbox.maxEntries));
	} catch {
		// Keep going: failed records stay in memory of the file until next time.
	}
	return { delivered, pending: failed.length };
}
