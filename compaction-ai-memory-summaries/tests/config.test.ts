import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, loadConfig, mergeConfig } from "../src/config";

const dirs: string[] = [];
function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "cpl-config-"));
	dirs.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("config", () => {
	test("merges nested overrides", () => {
		const cfg = mergeConfig({
			enabled: false,
			command: "/opt/ai-memory",
			dataDir: "/srv/memory",
			workspace: "default",
			anonymousProject: "_misc",
			requireAlias: true,
			timezone: "Europe/Paris",
			alias: { static: "Foo", hubRegistry: false },
			pending: { enabled: false, maxEntries: 5 },
			startupCheckpoint: { enabled: false, includeAnonymous: true, maxChars: 500 },
			redactPatterns: ["secret-\\w+"],
		});
		expect(cfg.enabled).toBe(false);
		expect(cfg.command).toBe("/opt/ai-memory");
		expect(cfg.dataDir).toBe("/srv/memory");
		expect(cfg.workspace).toBe("default");
		expect(cfg.anonymousProject).toBe("_misc");
		expect(cfg.requireAlias).toBe(true);
		expect(cfg.timezone).toBe("Europe/Paris");
		expect(cfg.alias.static).toBe("Foo");
		expect(cfg.alias.env).toBe(DEFAULT_CONFIG.alias.env);
		expect(cfg.alias.hubRegistry).toBe(false);
		expect(cfg.pending).toEqual({ enabled: false, maxEntries: 5, retryIntervalMs: 30000 });
		expect(cfg.startupCheckpoint).toEqual({ enabled: false, includeAnonymous: true, maxChars: 500 });
		expect(cfg.redactPatterns).toEqual(["secret-\\w+"]);
	});

	test("missing config file yields defaults without error", () => {
		const path = join(tempDir(), "missing.yml");
		const loaded = loadConfig({ COMPACTION_SUMMARIES_CONFIG: path });
		expect(loaded.error).toBeUndefined();
		expect(loaded.config.enabled).toBe(true);
		expect(loaded.config.workspace).toBeNull();
		expect(loaded.config.anonymousProject).toBe("_anonymous");
		expect(loaded.config.requireAlias).toBe(false);
		expect(loaded.config.timezone).toBe("America/New_York");
	});

	test("malformed config yields defaults and an error", () => {
		const path = join(tempDir(), "bad.yml");
		writeFileSync(path, "enabled: [unclosed\n", "utf8");
		const loaded = loadConfig({ COMPACTION_SUMMARIES_CONFIG: path });
		expect(loaded.error).toBeDefined();
		expect(loaded.config.enabled).toBe(true);
	});

	test("reads YAML overrides", () => {
		const path = join(tempDir(), "ok.yml");
		writeFileSync(path, "enabled: false\nalias:\n  static: bar\n", "utf8");
		const loaded = loadConfig({ COMPACTION_SUMMARIES_CONFIG: path });
		expect(loaded.error).toBeUndefined();
		expect(loaded.config.enabled).toBe(false);
		expect(loaded.config.alias.static).toBe("bar");
	});
});
