import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AiMemoryClient, CallResult } from "../src/client";
import { DEFAULT_CONFIG, mergeConfig } from "../src/config";
import { enqueuePending, flushPending } from "../src/pending";

const dirs: string[] = [];
function tempPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "cpl-pending-"));
	dirs.push(dir);
	return join(dir, "pending-writes.jsonl");
}

function client(ok: boolean): AiMemoryClient {
	return {
		async call(): Promise<CallResult> {
			return ok ? { ok: true } : { ok: false, error: "down" };
		},
	};
}

describe("pending writes", () => {
	test("caps the queue and drops the oldest record", () => {
		const path = tempPath();
		const cfg = mergeConfig({ pending: { enabled: true, maxEntries: 1 } });
		enqueuePending(cfg, { tool: "memory_write_page", args: { path: "a" }, cwd: "D:/tmp" }, path);
		enqueuePending(cfg, { tool: "memory_write_page", args: { path: "b" }, cwd: "D:/tmp" }, path);
		const lines = readFileSync(path, "utf8").trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain('"path":"b"');
	});

	test("flush delivers and removes records", async () => {
		const path = tempPath();
		const cfg = mergeConfig({ pending: { enabled: true, maxEntries: 10 } });
		enqueuePending(cfg, { tool: "memory_write_page", args: { path: "a" }, cwd: "D:/tmp" }, path);
		const failed = await flushPending(client(false), cfg, path);
		expect(failed).toEqual({ delivered: 0, pending: 1 });
		const delivered = await flushPending(client(true), cfg, path);
		expect(delivered).toEqual({ delivered: 1, pending: 0 });
	});

	test("disabled pending writes nothing", () => {
		const path = tempPath();
		const cfg = mergeConfig({ pending: { enabled: false } });
		enqueuePending(cfg, { tool: "memory_write_page", args: {}, cwd: "D:/tmp" }, path);
		expect(existsSync(path)).toBe(false);
	});

	test("defaults enable a bounded queue", () => {
		expect(DEFAULT_CONFIG.pending.enabled).toBe(true);
		expect(DEFAULT_CONFIG.pending.maxEntries).toBeGreaterThan(0);
	});

	test("oldest records are dropped before the cap is exceeded", () => {
		const path = tempPath();
		const cfg = mergeConfig({ pending: { enabled: true, maxEntries: 2 } });
		for (const name of ["a", "b", "c"]) {
			enqueuePending(cfg, { tool: "memory_write_page", args: { path: name }, cwd: "D:/tmp" }, path);
		}
		const lines = readFileSync(path, "utf8").trim().split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain('"path":"b"');
		expect(lines[1]).toContain('"path":"c"');
	});

	test("flush caps the file after re-queueing failures", async () => {
		const path = tempPath();
		const cfg = mergeConfig({ pending: { enabled: true, maxEntries: 2 } });
		for (const name of ["a", "b", "c"]) {
			enqueuePending(cfg, { tool: "memory_write_page", args: { path: name }, cwd: "D:/tmp" }, path);
		}
		// The enqueue above already capped to b, c.
		const result = await flushPending(client(false), cfg, path);
		expect(result.pending).toBe(2);
		const lines = readFileSync(path, "utf8").trim().split("\n");
		expect(lines).toHaveLength(2);
	});

	test("teardown removes temp dirs", () => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
		expect(dirs).toHaveLength(0);
	});
});