import { describe, expect, test } from "bun:test";
import type { AiMemoryClient, CallResult } from "../src/client";
import { extractHits, formatRecall, recall } from "../src/recall";

const paths = [
	"timeline/2026-01-01/s1/20260101T000000Z-aaaaaaaa.md",
	"timeline/2026-01-01/s1/20260301T000000Z-bbbbbbbb.md",
	"timeline/2026-01-01/s1/20260201T000000Z-cccccccc.md",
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
		expect(calls[0].args).toMatchObject({
			query: "*",
			kind: "compaction-summary",
			workspace: "default",
			project: "foo",
		});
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

	test("session scope uses a global text query", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		await recall(fakeClient(calls), { session_id: "abc" }, { sessionId: "s1", alias: null, cwd: "D:/tmp" });
		expect(calls[0].args).toMatchObject({ query: "abc", global: true });
		expect(calls[0].args).not.toHaveProperty("project");
		expect(calls[0].args).not.toHaveProperty("tag");
	});

	test("alias scope targets the alias project for query and read", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const result = await recall(
			fakeClient(calls),
			{ alias: "foo", full: true },
			{
				sessionId: "s1",
				alias: "foo",
				cwd: "D:/tmp",
				workspace: "compactions",
				anonymousProject: "_anonymous",
				timezone: "Europe/Paris",
			},
		);
		expect(calls[0].args).toMatchObject({
			workspace: "compactions",
			project: "foo",
		});
		expect(calls[1].args).toMatchObject({ workspace: "compactions", project: "foo" });
		expect(result.scope).toBe("alias foo");
		expect(result.timezone).toBe("Europe/Paris");
	});

	test("anonymous alias scope uses the configured anonymous project", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		await recall(
			fakeClient(calls),
			{ alias: "_anonymous" },
			{ sessionId: "s1", alias: null, cwd: "D:/tmp", workspace: "compactions", anonymousProject: "_misc" },
		);
		expect(calls[0].args).toMatchObject({ workspace: "compactions", project: "_misc" });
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

	test("extractHits ignores malformed rows and reads global hits", () => {
		expect(extractHits({ hits: [{ path: "a.md" }, { nope: true }, null] })).toMatchObject([
			{ path: "a.md", stamp: "" },
		]);
		expect(
			extractHits({
				global_hits: [
					{
						workspace_name: "compactions",
						project_name: "foo",
						path: "timeline/2026-01-01/s1/20260101T000000Z-aaaaaaaa.md",
					},
				],
			}),
		).toEqual([
			{
				path: "timeline/2026-01-01/s1/20260101T000000Z-aaaaaaaa.md",
				title: undefined,
				snippet: undefined,
				workspace: "compactions",
				project: "foo",
				stamp: "20260101T000000Z",
			},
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
