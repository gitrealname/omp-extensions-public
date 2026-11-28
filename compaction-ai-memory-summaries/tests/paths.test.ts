import { describe, expect, test } from "bun:test";
import {
	compactUtc,
	entryShortId,
	humanUtc,
	indexPath,
	isValidTimezone,
	normalizeAlias,
	normalizeTimezone,
	pagePath,
	pathStamp,
} from "../src/paths";

describe("paths", () => {
	test("normalizes aliases and rejects unsafe values", () => {
		expect(normalizeAlias(" Foo ")).toBe("foo");
		expect(normalizeAlias("a.b-c_d")).toBe("a.b-c_d");
		expect(normalizeAlias("_anonymous")).toBeNull();
		expect(normalizeAlias("../etc")).toBeNull();
		expect(normalizeAlias("bad alias")).toBeNull();
		expect(normalizeAlias("x".repeat(65))).toBeNull();
	});

	test("formats compact UTC from ISO", () => {
		expect(compactUtc("2026-11-27T12:45:01.123Z")).toBe("20261127T124501Z");
		expect(compactUtc("not-a-date")).toBeNull();
	});

	test("formats compact UTC in the configured timezone", () => {
		expect(humanUtc("20261127T124501Z", "America/New_York")).toBe("11/27/2026 07:45:01");
		expect(humanUtc("20261127T124501Z", "Europe/Paris")).toBe("11/27/2026 13:45:01");
		expect(humanUtc("20261127T124501Z", "ET")).toBe("11/27/2026 07:45:01");
		expect(humanUtc("20261127T124501Z", "Not/AZone")).toBe("11/27/2026 12:45:01");
		expect(humanUtc("bad", "UTC")).toBe("");
	});

	test("normalizes timezone aliases and validates zones", () => {
		expect(normalizeTimezone(" ETC/ET ")).toBe("America/New_York");
		expect(normalizeTimezone("Europe/Paris")).toBe("Europe/Paris");
		expect(isValidTimezone("ET")).toBe(true);
		expect(isValidTimezone("Not/AZone")).toBe(false);
	});

	test("derives the entry short id from hex", () => {
		expect(entryShortId("01a21f4f-ced6-7452-b343-6491290921e0")).toBe("01a21f4f");
		expect(entryShortId(null)).toBe("00000000");
	});

	test("builds alias and anonymous paths", () => {
		expect(pagePath("foo", "sess-1", "20261127T124501Z", "01a21f4f-aaaa")).toBe(
			"compactions/foo/sess-1/20261127T124501Z-01a21f4f.md",
		);
		expect(pagePath(null, "sess-1", "20261127T124501Z", "01a21f4f")).toBe(
			"compactions/_anonymous/sess-1/20261127T124501Z-01a21f4f.md",
		);
	});

	test("extracts a sortable stamp", () => {
		expect(pathStamp("compactions/foo/s/20261127T124501Z-01a21f4f.md")).toBe("20261127T124501Z");
		expect(pathStamp("compactions/foo/index.md")).toBe("");
	});

	test("builds the index path", () => {
		expect(indexPath("foo")).toBe("compactions/foo/INDEX.md");
		expect(indexPath(null)).toBe("compactions/_anonymous/INDEX.md");
	});
});
