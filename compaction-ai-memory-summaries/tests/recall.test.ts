import { describe, expect, test } from "bun:test";
import type { AiMemoryClient, CallResult } from "../src/client";
import { extractHits, formatRecall, recall } from "../src/recall";

const paths = [
	"compactions/foo/s1/20260101T000000Z-aaaaaaaa.md",
	"compactions/foo/s1/20260301T000000Z-bbbbbbbb.md",
	"compactions/foo/s1/20260201T000000Z-cccccccc.md",
];

function fakeClient(calls: Array<{ tool: string; args: Record<string, unknown> }>): AiMemoryClient {
	return {
		async call(tool: string, args: Record<string, unknown>): Promise<CallResult> {
			calls.push({ tool, args });
			if (tool === "memory_query") {
				return {
					ok: true,
					data: {
						hits: paths.map(path => ({ path, title: `title ${path.slice(-12)}`, snippet: "snippet" })),
					},
				};
			}
			if (tool === "memory_read_page") {
				return { ok: true, data: { path: args.path, body: `body:${args.path}` } };
			}
			return { ok: false, error: `unexpected ${tool}` };
		},
	};
}

describe("recall", () => {
	test("sorts hits by path timestamp, not rank order", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const result = await recall(fakeClient(calls), { alias: "foo" }, { sessionId: "s1", alias: "foo", cwd: "D:/tmp" });
		expect(result.hits.map(h => h.path)).toEqual([paths[1], paths[2], paths[0]]);
		expect(calls[0].args).toMatchObject({ query: "*", kind: "compaction-summary", path_prefix: "compactions/foo/" });
	});

	test("latest returns one and full fetches bodies", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const result = await recall(
			fakeClient(calls),
			{ alias: "foo", latest: true, full: true },
			{ sessionId: "s1", alias: "foo", cwd: "D:/tmp" },
		);
		expect(result.hits).toHaveLength(1);
		expect(result.hits[0].path).toBe(paths[1]);
		expect(result.hits[0].body).toBe(`body:${paths[1]}`);
		expect(calls.some(c => c.tool === "memory_read_page")).toBe(true);
	});

	test("session scope uses a tag", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		await recall(fakeClient(calls), { session_id: "abc" }, { sessionId: "s1", alias: null, cwd: "D:/tmp" });
		expect(calls[0].args).toMatchObject({ tag: "session:abc" });
	});

	test("project scope targets the ledger project for query and read", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const result = await recall(
			fakeClient(calls),
			{ alias: "foo", full: true },
			{ sessionId: "s1", alias: "foo", cwd: "D:/tmp", workspace: "default", project: "compactions", timezone: "Europe/Paris" },
		);
		expect(calls[0].args).toMatchObject({
			workspace: "default",
			project: "compactions",
			path_prefix: "compactions/foo/",
		});
		expect(calls[1].args).toMatchObject({ workspace: "default", project: "compactions" });
		expect(result.scope).toBe("compactions/alias foo");
		expect(result.timezone).toBe("Europe/Paris");
	});

	test("as_of filters by the path stamp", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const result = await recall(
			fakeClient(calls),
			{ alias: "foo", as_of: "2026-02-01T00:00:00Z" },
			{ sessionId: "s1", alias: "foo", cwd: "D:/tmp" },
		);
		expect(result.hits.map(h => h.path)).toEqual([paths[2], paths[0]]);
	});

	test("extractHits ignores malformed rows", () => {
		expect(extractHits({ hits: [{ path: "a.md" }, { nope: true }, null] })).toEqual([
			{ path: "a.md", title: undefined, snippet: undefined, stamp: "" },
		]);
	});

	test("formatRecall reports an empty scope", () => {
		expect(formatRecall({ scope: "alias foo", timezone: "UTC", hits: [] })).toBe(
			"No compaction summaries for alias foo.",
		);
	});

	test("formatRecall adds the configured local time", () => {
		const text = formatRecall({
			scope: "alias foo",
			timezone: "America/New_York",
			hits: [{ path: "compactions/foo/s1/20261127T124501Z-aaaaaaaa.md", stamp: "20261127T124501Z" }],
		});
		expect(text).toContain("## 20261127T124501Z (11/27/2026 07:45:01)");
	});
});
