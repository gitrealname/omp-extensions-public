import { describe, expect, test } from "bun:test";
import type { AiMemoryClient, CallResult } from "../src/client";
import { refreshIndex } from "../src/timeline";

function fakeClient(): { client: AiMemoryClient; written: Record<string, unknown> | null } {
	const state: { written: Record<string, unknown> | null } = { written: null };
	const client: AiMemoryClient = {
		async call(tool, args): Promise<CallResult> {
			if (tool === "memory_query") {
				return {
					ok: true,
					data: {
						hits: [
							{ path: "timeline/2026-03-01/s1/20260301T000000Z-bbbbbbbb.md", title: "newer" },
							{ path: "timeline/2026-01-01/s1/20260101T000000Z-aaaaaaaa.md", title: "older" },
						],
					},
				};
			}
			if (tool === "memory_write_page") {
				state.written = args;
				return { ok: true, data: { path: args.path } };
			}
			return { ok: false, error: `unexpected ${tool}` };
		},
	};
	return { client, get written() { return state.written; } } as any;
}

describe("index", () => {
	test("writes a reverse-chronological timeline with wikilinks", async () => {
		const fake = fakeClient();
		const result = await refreshIndex(fake.client, "foo", "D:/tmp");
		expect(result).toEqual({ path: "INDEX.md", pages: 2 });
		const written = fake.written!;
		const body = String(written.body);
		expect(body).toContain("[[timeline/2026-03-01/s1/20260301T000000Z-bbbbbbbb]]");
		expect(body.indexOf("20260301")).toBeLessThan(body.indexOf("20260101"));
		expect(written.kind).toBe("compaction-index");
	});

	test("writes the index into the configured project", async () => {
		const fake = fakeClient();
		await refreshIndex(fake.client, "foo", "D:/tmp", { workspace: "compactions", project: "foo" }, "America/New_York");
		expect(fake.written).toMatchObject({ workspace: "compactions", project: "foo" });
		expect(String(fake.written!.body)).toContain("02/28/2026 19:00:00");
	});

	test("builds the anonymous index when no alias is given", async () => {
		const fake = fakeClient();
		const result = await refreshIndex(fake.client, null, "D:/tmp");
		expect(result.path).toBe("INDEX.md");
		expect(fake.written).toMatchObject({ project: "_anonymous" });
	});
});
