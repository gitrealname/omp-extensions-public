import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AiMemoryClient, CallResult } from "../src/client";
import { DEFAULT_CONFIG, mergeConfig } from "../src/config";
import { enqueueOutbox, flushOutbox } from "../src/outbox";

const dirs: string[] = [];
function tempFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "cpl-outbox-"));
	dirs.push(dir);
	return join(dir, "outbox.jsonl");
}

afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function client(ok: boolean): AiMemoryClient {
	return {
		async call(): Promise<CallResult> {
			return ok ? { ok: true, data: {} } : { ok: false, error: "down" };
		},
	};
}

describe("outbox", () => {
	test("caps at maxEntries, keeping the newest", async () => {
		const path = tempFile();
		const cfg = mergeConfig({ outbox: { enabled: true, maxEntries: 1 } });
		enqueueOutbox(cfg, { tool: "memory_write_page", args: { path: "a" }, cwd: "D:/tmp" }, path);
		enqueueOutbox(cfg, { tool: "memory_write_page", args: { path: "b" }, cwd: "D:/tmp" }, path);
		const lines = readFileSync(path, "utf8").trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0]).args.path).toBe("b");
	});

	test("flushes delivered records and keeps failures", async () => {
		const path = tempFile();
		const cfg = mergeConfig({});
		enqueueOutbox(cfg, { tool: "memory_write_page", args: { path: "a" }, cwd: "D:/tmp" }, path);
		const failed = await flushOutbox(client(false), cfg, path);
		expect(failed).toEqual({ delivered: 0, pending: 1 });
		const delivered = await flushOutbox(client(true), cfg, path);
		expect(delivered).toEqual({ delivered: 1, pending: 0 });
		expect(existsSync(path)).toBe(true);
		expect(readFileSync(path, "utf8").trim()).toBe("");
	});

	test("disabled outbox writes nothing", () => {
		const path = tempFile();
		const cfg = mergeConfig({ outbox: { enabled: false } });
		enqueueOutbox(cfg, { tool: "memory_write_page", args: {}, cwd: "D:/tmp" }, path);
		expect(existsSync(path)).toBe(false);
	});

	test("default config is the shared default", () => {
		expect(DEFAULT_CONFIG.outbox.enabled).toBe(true);
	});
});
