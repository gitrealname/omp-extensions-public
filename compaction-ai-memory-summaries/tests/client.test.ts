import { describe, expect, test } from "bun:test";
import { CliClient } from "../src/client";
import { mergeConfig } from "../src/config";

describe("cli client", () => {
	test("missing ai-memory binary returns an error instead of throwing", async () => {
		const client = new CliClient(mergeConfig({ command: "ai-memory-not-installed-probe" }));
		const result = await client.call("memory_query", { query: "*" }, "D:/");
		expect(result.ok).toBe(false);
		expect(typeof result.error).toBe("string");
		expect(result.error!.length).toBeGreaterThan(0);
	});

	test("failing command keeps the error short", async () => {
		const client = new CliClient(mergeConfig({ command: "ai-memory-not-installed-probe" }));
		const result = await client.call("memory_write_page", { path: "x.md", body: "x" }, "D:/");
		expect(result.ok).toBe(false);
		expect(result.error).not.toContain("\n\n");
	});
});