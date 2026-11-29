import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AliasConfig {
	static: string | null;
	env: string;
	hubRegistry: boolean;
}

export interface PendingConfig {
	enabled: boolean;
	maxEntries: number;
	retryIntervalMs: number;
}

export interface StartupCheckpointConfig {
	enabled: boolean;
	includeAnonymous: boolean;
	maxChars: number;
}

export interface Config {
	enabled: boolean;
	command: string;
	dataDir: string | null;
	workspace: string | null;
	anonymousProject: string;
	requireAlias: boolean;
	timezone: string;
	alias: AliasConfig;
	includeSubagents: boolean;
	maxBodyBytes: number;
	timeoutMs: number;
	pending: PendingConfig;
	startupCheckpoint: StartupCheckpointConfig;
	redactPatterns: string[];
}

export const DEFAULT_CONFIG: Config = {
	enabled: true,
	command: "ai-memory",
	dataDir: null,
	workspace: null,
	anonymousProject: "_anonymous",
	requireAlias: false,
	timezone: "America/New_York",
	alias: { static: null, env: "MSG_ALIAS", hubRegistry: true },
	includeSubagents: false,
	maxBodyBytes: 262144,
	timeoutMs: 30000,
	pending: { enabled: true, maxEntries: 50, retryIntervalMs: 30000 },
	startupCheckpoint: { enabled: true, includeAnonymous: false, maxChars: 1200 },
	redactPatterns: [],
};

export function defaultConfigPath(env: Record<string, string | undefined> = Bun.env): string {
	const override = env.COMPACTION_SUMMARIES_CONFIG?.trim();
	if (override) return override;
	return join(homedir(), ".omp", "agent", "compaction-summaries.yml");
}

export function pendingPath(): string {
	return join(homedir(), ".omp", "agent", "compaction-summaries", "pending-writes.jsonl");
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

function asProject(value: unknown, fallback: string): string {
	const project = asString(value, null);
	return project && /^[A-Za-z0-9._-]{1,80}$/.test(project) ? project : fallback;
}

export function mergeConfig(raw: unknown, base: Config = DEFAULT_CONFIG): Config {
	const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const aliasRaw = root.alias && typeof root.alias === "object" ? (root.alias as Record<string, unknown>) : {};
	const pendingRaw = root.pending && typeof root.pending === "object" ? (root.pending as Record<string, unknown>) : {};
	const checkpointRaw = root.startupCheckpoint && typeof root.startupCheckpoint === "object" ? (root.startupCheckpoint as Record<string, unknown>) : {};
	return {
		enabled: asBool(root.enabled, base.enabled),
		command: asString(root.command, base.command) ?? base.command,
		dataDir: asString(root.dataDir, base.dataDir),
		workspace: asString(root.workspace, base.workspace),
		anonymousProject: asProject(root.anonymousProject, base.anonymousProject),
		requireAlias: asBool(root.requireAlias, base.requireAlias),
		timezone: asString(root.timezone, base.timezone) ?? base.timezone,
		alias: {
			static: asString(aliasRaw.static, base.alias.static),
			env: asString(aliasRaw.env, base.alias.env) ?? base.alias.env,
			hubRegistry: asBool(aliasRaw.hubRegistry, base.alias.hubRegistry),
		},
		includeSubagents: asBool(root.includeSubagents, base.includeSubagents),
		maxBodyBytes: asPositiveInt(root.maxBodyBytes, base.maxBodyBytes),
		timeoutMs: asPositiveInt(root.timeoutMs, base.timeoutMs),
		pending: {
			enabled: asBool(pendingRaw.enabled, base.pending.enabled),
			maxEntries: asPositiveInt(pendingRaw.maxEntries, base.pending.maxEntries),
			retryIntervalMs: asPositiveInt(pendingRaw.retryIntervalMs, base.pending.retryIntervalMs),
		},
		startupCheckpoint: {
			enabled: asBool(checkpointRaw.enabled, base.startupCheckpoint.enabled),
			includeAnonymous: asBool(checkpointRaw.includeAnonymous, base.startupCheckpoint.includeAnonymous),
			maxChars: asPositiveInt(checkpointRaw.maxChars, base.startupCheckpoint.maxChars),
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
