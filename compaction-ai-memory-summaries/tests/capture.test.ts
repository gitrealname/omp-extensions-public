import { describe, expect, test } from "bun:test";
import { buildRecord, pageArgs } from "../src/capture";
import { DEFAULT_CONFIG, mergeConfig } from "../src/config";

const entry = {
	summary: "Worked on the parser. password=hunter2 and sk-abcdefghijklmnopqrstuvwxyz.",
	id: "01a21f4f-ced6-7452-b343-6491290921e0",
	timestamp: "2026-11-27T12:45:01.123Z",
	method: "soft",
	tokensBefore: 1234,
	tokensAfter: 456,
};

describe("capture", () => {
	test("builds an aliased record", () => {
		const record = buildRecord(entry, "sess-1", "foo", "D:/tmp", DEFAULT_CONFIG)!;
		expect(record.path).toBe("timeline/2026-11-27/sess-1/20261127T124501Z-01a21f4f.md");
		expect(record.tags).toEqual(["compaction", "session:sess-1", "alias:foo"]);
		expect(record.session_id).toBe("sess-1");
		expect(record.title).toContain("20261127T124501Z (11/27/2026 07:45:01)");
		expect(record.body).toContain("| cwd | D:/tmp |");
		expect(record.body).toContain("| compacted_at_local | 11/27/2026 07:45:01 (America/New_York) |");
		expect(record.body).toContain("| method | soft |");
		expect(record.body).toContain("| tokens_before / after | 1234 / 456 |");
		expect(record.body).toContain("| git_head | — |");
	});

	test("anonymous records carry no alias tag", () => {
		const record = buildRecord(entry, "sess-1", null, "D:/tmp", DEFAULT_CONFIG)!;
		expect(record.path).toBe("timeline/2026-11-27/sess-1/20261127T124501Z-01a21f4f.md");
		expect(record.tags).toEqual(["compaction", "session:sess-1"]);
		expect(record.title).toContain("session sess-1");
	});

	test("redacts built-in credential patterns", () => {
		const record = buildRecord(entry, "sess-1", null, "D:/tmp", DEFAULT_CONFIG)!;
		expect(record.body).toContain("[REDACTED API KEY]");
		expect(record.body).toContain("password=[REDACTED]");
		expect(record.body).not.toContain("hunter2");
		expect(record.abstract).not.toContain("hunter2");
		expect(record.abstract).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
	});

	test("applies configured redaction patterns", () => {
		const cfg = mergeConfig({ redactPatterns: ["parser"] });
		const record = buildRecord(entry, "sess-1", null, "D:/tmp", cfg)!;
		expect(record.body).toContain("[REDACTED]");
		expect(record.body).not.toContain("parser");
	});

	test("hash is stable for identical summaries", () => {
		const a = buildRecord(entry, "s1", null, "D:/tmp", DEFAULT_CONFIG)!;
		const b = buildRecord({ ...entry, id: "other-id" }, "s1", null, "D:/tmp", DEFAULT_CONFIG)!;
		expect(a.hash).toBe(b.hash);
	});

	test("rejects entries without summary or valid timestamp", () => {
		expect(buildRecord({ ...entry, summary: "  " }, "s1", null, "D:/tmp", DEFAULT_CONFIG)).toBeNull();
		expect(buildRecord({ ...entry, timestamp: "bad" }, "s1", null, "D:/tmp", DEFAULT_CONFIG)).toBeNull();
	});

	test("pageArgs targets the alias project without a session id", () => {
		const record = buildRecord(entry, "sess-1", "foo", "D:/tmp", DEFAULT_CONFIG)!;
		const args = pageArgs(record, mergeConfig({ workspace: "compactions" }));
		expect(args).toMatchObject({ workspace: "compactions", project: "foo", path: record.path });
		expect(args.session_id).toBeUndefined();
	});

	test("pageArgs sends anonymous records to the anonymous project", () => {
		const record = buildRecord(entry, "sess-1", null, "D:/tmp", DEFAULT_CONFIG)!;
		const args = pageArgs(record, mergeConfig({ workspace: "compactions", anonymousProject: "_misc" }));
		expect(args).toMatchObject({ workspace: "compactions", project: "_misc" });
		expect(args.session_id).toBeUndefined();
	});

	test("truncates oversized summaries", () => {
		const cfg = mergeConfig({ maxBodyBytes: 80 });
		const record = buildRecord({ ...entry, summary: "x".repeat(200) }, "s1", null, "D:/tmp", cfg)!;
		expect(record.body).toContain("[truncated at 80 bytes]");
	});
});
