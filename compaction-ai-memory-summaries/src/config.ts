import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AliasConfig {
	static: string | null;
	env: string;
	hubRegistry: boolean;
}

export interface OutboxConfig {
	enabled: boolean;
	maxEntries: number;
}

export interface Config {
	enabled: boolean;
	command: string;
	dataDir: string | null;
	alias: AliasConfig;
	includeSubagents: boolean;
	maxBodyBytes: number;
	timeoutMs: number;
	outbox: OutboxConfig;
	redactPatterns: string[];
}

export const DEFAULT_CONFIG: Config = {
	enabled: true,
	command: "ai-memory",
	dataDir: null,
	alias: { static: null, env: "MSG_ALIAS", hubRegistry: true },
	includeSubagents: false,
	maxBodyBytes: 262144,
	timeoutMs: 5000,
	outbox: { enabled: true, maxEntries: 50 },
	redactPatterns: [],
};

export function defaultConfigPath(env: Record<string, string | undefined> = Bun.env): string {
	const override = env.COMPACTION_SUMMARIES_CONFIG?.trim();
	if (override) return override;
	return join(homedir(), ".omp", "agent", "compaction-summaries.yml");
}

export function outboxPath(): string {
	return join(homedir(), ".omp", "agent", "compaction-summaries", "outbox.jsonl");
}

function asBool(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function asString(value: unknown, fallback: string | null): string | null {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

function asPositiveInt(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function mergeConfig(raw: unknown, base: Config = DEFAULT_CONFIG): Config {
	const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const aliasRaw = root.alias && typeof root.alias === "object" ? (root.alias as Record<string, unknown>) : {};
	const outboxRaw = root.outbox && typeof root.outbox === "object" ? (root.outbox as Record<string, unknown>) : {};
	return {
		enabled: asBool(root.enabled, base.enabled),
		command: asString(root.command, base.command) ?? base.command,
		dataDir: asString(root.dataDir, base.dataDir),
		alias: {
			static: asString(aliasRaw.static, base.alias.static),
			env: asString(aliasRaw.env, base.alias.env) ?? base.alias.env,
			hubRegistry: asBool(aliasRaw.hubRegistry, base.alias.hubRegistry),
		},
		includeSubagents: asBool(root.includeSubagents, base.includeSubagents),
		maxBodyBytes: asPositiveInt(root.maxBodyBytes, base.maxBodyBytes),
		timeoutMs: asPositiveInt(root.timeoutMs, base.timeoutMs),
		outbox: {
			enabled: asBool(outboxRaw.enabled, base.outbox.enabled),
			maxEntries: asPositiveInt(outboxRaw.maxEntries, base.outbox.maxEntries),
		},
		redactPatterns: Array.isArray(root.redactPatterns)
			? root.redactPatterns.filter((p): p is string => typeof p === "string" && p.length > 0)
			: base.redactPatterns,
	};
}

export interface LoadedConfig {
	config: Config;
	path: string;
	error?: string;
}

export function loadConfig(env: Record<string, string | undefined> = Bun.env): LoadedConfig {
	const path = defaultConfigPath(env);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { config: DEFAULT_CONFIG, path };
		return { config: DEFAULT_CONFIG, path, error: `read failed: ${String(error)}` };
	}
	try {
		const parsed = Bun.YAML.parse(text);
		return { config: mergeConfig(parsed), path };
	} catch (error) {
		return { config: DEFAULT_CONFIG, path, error: `parse failed: ${String(error)}` };
	}
}
