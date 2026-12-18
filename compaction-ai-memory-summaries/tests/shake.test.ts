import { describe, expect, test } from "bun:test";
import { buildShakeRecord, isShakeEntry, newShakeEntriesFor, pageArgs, shakeEntryEpochMs } from "../src/capture";
import { DEFAULT_CONFIG, mergeConfig } from "../src/config";

const shakeEntry = {
	type: "custom",
	customType: "shake-delta-v1",
	id: "1d5dd68d",
	timestamp: "2026-12-18T03:15:08.456Z",
	data: {
		at: 1797563708456,
		ops: [
			{ kind: "toolExchange", level: "collapse", entryId: "a" },
			{ kind: "thinking", entryId: "b" },
			{ kind: "toolResult", level: "elide", entryId: "c" },
		],
		marker: { method: "shake", trigger: "cold-resume", tokensBefore: 159619, tokensFreed: 45024, tokensAfter: 114595 },
		anchor: { entryId: "ec5a0c93", tokensRemoved: 45024 },
	},
};

describe("shake entry detection", () => {
	test("matches the shake- prefix, including future versions", () => {
		expect(isShakeEntry(shakeEntry)).toBe(true);
		expect(isShakeEntry({ ...shakeEntry, customType: "shake-delta-v2" })).toBe(true);
		expect(isShakeEntry({ ...shakeEntry, customType: "shake-spotlight-v1" })).toBe(true);
		expect(isShakeEntry({ ...shakeEntry, customType: "shake" })).toBe(true);
	});

	test("rejects other custom types and non-custom entries", () => {
		expect(isShakeEntry({ ...shakeEntry, customType: "shakey-thing" })).toBe(false);
		expect(isShakeEntry({ ...shakeEntry, customType: "job_result" })).toBe(false);
		expect(isShakeEntry({ type: "compaction", customType: "shake-delta-v1" })).toBe(false);
		expect(isShakeEntry(null)).toBe(false);
		expect(isShakeEntry("shake-delta-v1")).toBe(false);
	});
});

describe("shake record builder", () => {
	test("builds a compaction page from the shake delta", () => {
		const record = buildShakeRecord(shakeEntry, "sess-1", "insurance", "D:/Work/nt8py", DEFAULT_CONFIG)!;
		expect(record).not.toBeNull();
		expect(record.path).toBe("timeline/2026-12-17/sess-1/20261218T031508Z-1d5dd68d.md");
		expect(record.kind).toBe("compaction-summary");
		expect(record.title).toBe("Compaction 20261218T031508Z (12/17/2026 22:15:08) — alias:insurance");
		expect(record.tags).toEqual(["compaction", "session:sess-1", "alias:insurance", "context-shake"]);
		expect(record.body).toContain("| method | shake |");
		expect(record.body).toContain("| shake_type | shake-delta-v1 |");
		expect(record.body).toContain("| trigger | cold-resume |");
		expect(record.body).toContain("| tokens_before / after | 159619 / 114595 |");
		expect(record.body).toContain("| tokens_freed | 45024 |");
		expect(record.body).toContain("| ops | 3 (");
		expect(record.body).toContain("thinking ×1");
		expect(record.body).toContain("toolExchange:collapse ×1");
		expect(record.abstract).toContain("shake (cold-resume)");
		expect(record.abstract).toContain("freed 45024");
	});

	test("anonymous records carry no alias tag", () => {
		const record = buildShakeRecord(shakeEntry, "sess-1", null, "D:/Work/nt8py", DEFAULT_CONFIG)!;
		expect(record.tags).toEqual(["compaction", "session:sess-1", "context-shake"]);
		expect(record.title).toContain("session sess-1");
	});

	test("pageArgs targets the alias project", () => {
		const record = buildShakeRecord(shakeEntry, "sess-1", "insurance", "D:/Work/nt8py", DEFAULT_CONFIG)!;
		const args = pageArgs(record, mergeConfig({ workspace: "compactions" }));
		expect(args).toMatchObject({ workspace: "compactions", project: "insurance", path: record.path });
		expect(args.session_id).toBeUndefined();
	});

	test("falls back to data.at when the entry has no timestamp", () => {
		const { timestamp, ...rest } = shakeEntry;
		const record = buildShakeRecord(rest, "sess-1", "foo", "D:/tmp", DEFAULT_CONFIG)!;
		expect(record.timestamp).toBe("20261218T031508Z");
		expect(record.path).toBe("timeline/2026-12-17/sess-1/20261218T031508Z-1d5dd68d.md");
		expect(record.body).toContain("| compacted_at | 2026-12-18T03:15:08.456Z |");
	});

	test("tolerates a future shake variant and unknown/missing fields", () => {
		const future = { ...shakeEntry, customType: "shake-delta-v2" };
		const record = buildShakeRecord(future, "sess-1", "foo", "D:/tmp", DEFAULT_CONFIG)!;
		expect(record.body).toContain("| shake_type | shake-delta-v2 |");
		expect(record.body).toContain("| method | shake |");

		const bare = { type: "custom", customType: "shake-future-v9", id: "abcdef01", timestamp: "2026-12-18T00:00:00Z" };
		const bareRecord = buildShakeRecord(bare, "sess-1", "foo", "D:/tmp", DEFAULT_CONFIG)!;
		expect(bareRecord.body).toContain("| trigger | — |");
		expect(bareRecord.body).toContain("| tokens_before / after | — / — |");
		expect(bareRecord.body).toContain("| ops | 0 |");
	});

	test("derives the method from the type when the marker is missing", () => {
		const spotlight = { type: "custom", customType: "shake-spotlight-v1", id: "abcdef02", timestamp: "2026-12-18T00:00:00Z" };
		expect(buildShakeRecord(spotlight, "s1", null, "D:/tmp", DEFAULT_CONFIG)!.body).toContain("| method | spotlight |");
	});

	test("returns null when no timestamp can be derived", () => {
		const { timestamp, ...rest } = shakeEntry;
		expect(buildShakeRecord({ ...rest, data: { ops: [] } }, "s1", null, "D:/tmp", DEFAULT_CONFIG)).toBeNull();
		expect(buildShakeRecord({ ...rest, timestamp: "not-a-date", data: { ops: [] } }, "s1", null, "D:/tmp", DEFAULT_CONFIG)).toBeNull();
	});

	test("shakeEntryEpochMs prefers the entry timestamp", () => {
		expect(shakeEntryEpochMs(shakeEntry)).toBe(Date.parse("2026-12-18T03:15:08.456Z"));
		const { timestamp, ...rest } = shakeEntry;
		expect(shakeEntryEpochMs(rest)).toBe(1797563708456);
	});
});

describe("newShakeEntriesFor", () => {
	test("skips entries older than the load time and marks them seen", () => {
		const seen = new Set<string>();
		const old = { ...shakeEntry, id: "old00001", timestamp: "2026-12-17T00:00:00Z" };
		const fresh = { ...shakeEntry, id: "new00002", timestamp: "2026-12-18T05:00:00Z" };
		const loadedAt = Date.parse("2026-12-18T04:00:00Z");
		const picked = newShakeEntriesFor([old, fresh], seen, loadedAt);
		expect(picked.map(e => e.id)).toEqual(["new00002"]);
		expect(seen.has("old00001")).toBe(true);
		expect(seen.has("new00002")).toBe(false);
	});

	test("never returns an entry already marked seen", () => {
		const seen = new Set(["1d5dd68d"]);
		const picked = newShakeEntriesFor([shakeEntry], seen, 0);
		expect(picked).toEqual([]);
	});

	test("ignores non-shake entries", () => {
		const seen = new Set<string>();
		const picked = newShakeEntriesFor(
			[{ type: "message", id: "m1" }, { type: "custom", customType: "job_result", id: "j1" }, shakeEntry],
			seen,
			0,
		);
		expect(picked).toHaveLength(1);
		expect(picked[0].id).toBe("1d5dd68d");
	});
});
