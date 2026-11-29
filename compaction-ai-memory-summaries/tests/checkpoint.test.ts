import { describe, expect, test } from "bun:test";
import type { AiMemoryClient } from "../src/client";
import {
	buildCheckpointText,
	hasConversationalHistory,
	isFreshSession,
	loadCheckpoint,
} from "../src/checkpoint";

describe("checkpoint", () => {
	test("detects conversational history but ignores bookkeeping entries", () => {
		expect(hasConversationalHistory([{ type: "session_init" }])).toBe(false);
		expect(hasConversationalHistory([{ type: "message", message: { role: "custom" } }])).toBe(false);
		expect(hasConversationalHistory([{ type: "message", message: { role: "user" } }])).toBe(true);
		expect(hasConversationalHistory([{ type: "message", message: { role: "assistant" } }])).toBe(true);
	});

	test("identifies a fresh session", () => {
		expect(isFreshSession({ sessionManager: { getEntries: () => [] } })).toBe(true);
		expect(isFreshSession({ sessionManager: { getEntries: () => [{ type: "message", message: { role: "user" } }] } })).toBe(false);
		expect(isFreshSession({})).toBe(false);
	});

	test("renders a stock ai-memory read call", () => {
		const text = buildCheckpointText(
			{
				alias: "insurance",
				workspace: "compactions",
				path: "timeline/2026-11-29/s1/20261129T200249Z-6c04b754.md",
				timestamp: "20261129T200249Z",
				timezone: "America/New_York",
				cwd: "D:/Work/nt8py",
				abstract: "Goal: finish the migration.",
			},
			1200,
		);
		expect(text).toContain("[COMPACTION CHECKPOINT]");
		expect(text).toContain("(11/29/2026 15:02:49 America/New_York)");
		expect(text).toContain("CWD at compaction: D:/Work/nt8py");
		expect(text).toContain('"workspace":"compactions"');
		expect(text).toContain("Last known state: Goal: finish the migration.");
		expect(text).not.toContain("compaction_recall");
	});

	test("caps the block", () => {
		const text = buildCheckpointText(
			{
				alias: "a",
				workspace: "w",
				path: "p.md",
				timestamp: "",
				timezone: "UTC",
				cwd: "",
				abstract: "x".repeat(500),
			},
			100,
		);
		expect(text.length).toBeLessThanOrEqual(120);
		expect(text).toContain("[checkpoint truncated]");
	});

	test("loads the latest page with its cwd and abstract", async () => {
		const client: AiMemoryClient = {
			async call(tool, args) {
				if (tool === "memory_query") {
					return {
						ok: true,
						data: { hits: [{ path: "timeline/2026-11-29/s1/20261129T200249Z-6c04b754.md", snippet: "snippet" }] },
					};
				}
				if (tool === "memory_read_page") {
					return {
						ok: true,
						data: {
							body: "| cwd | D:/Work/nt8py |\n",
							frontmatter: { abstract: "abstract text" },
						},
					};
				}
				return { ok: false, error: `unexpected ${tool}` };
			},
		};
		const checkpoint = await loadCheckpoint(
			client,
			"insurance",
			"D:/Work/nt8py",
			{ workspace: "compactions", project: "insurance" },
			"America/New_York",
		);
		expect(checkpoint).toMatchObject({
			alias: "insurance",
			workspace: "compactions",
			cwd: "D:/Work/nt8py",
			abstract: "abstract text",
			timestamp: "20261129T200249Z",
		});
	});
});
