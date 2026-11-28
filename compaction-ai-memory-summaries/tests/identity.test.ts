import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAlias } from "../src/identity";

const dirs: string[] = [];
function hubRoot(registry: unknown): string {
	const dir = mkdtempSync(join(tmpdir(), "cpl-hub-"));
	dirs.push(dir);
	writeFileSync(join(dir, "registry.json"), JSON.stringify(registry), "utf8");
	return dir;
}

afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const base = { static: null, env: "MSG_ALIAS", hubRegistry: true };

describe("identity", () => {
	test("static wins", () => {
		const res = resolveAlias({ ...base, static: "Fixed" }, "s1", { MSG_ALIAS: "env" });
		expect(res).toEqual({ alias: "fixed", source: "static" });
	});

	test("env is second", () => {
		const res = resolveAlias(base, "s1", { MSG_ALIAS: "EnvAlias" });
		expect(res).toEqual({ alias: "envalias", source: "env" });
	});

	test("hub registry is third", () => {
		const root = hubRoot({ s1: { aliases: ["hubby"] } });
		const res = resolveAlias({ ...base, msgRoot: root }, "s1", {});
		expect(res).toEqual({ alias: "hubby", source: "hub" });
	});

	test("a contested alias does not resolve", () => {
		const root = hubRoot({ s1: { aliases: ["shared"] }, s2: { aliases: ["shared"] } });
		const res = resolveAlias({ ...base, msgRoot: root }, "s1", {});
		expect(res).toEqual({ alias: null, source: "none" });
	});

	test("missing registry degrades to none", () => {
		const res = resolveAlias({ ...base, msgRoot: join(tmpdir(), "no-such-hub-dir") }, "s1", {});
		expect(res).toEqual({ alias: null, source: "none" });
	});

	test("invalid registry content degrades to none", () => {
		const dir = mkdtempSync(join(tmpdir(), "cpl-hub-"));
		dirs.push(dir);
		writeFileSync(join(dir, "registry.json"), "{not json", "utf8");
		const res = resolveAlias({ ...base, msgRoot: dir }, "s1", {});
		expect(res).toEqual({ alias: null, source: "none" });
	});
});
