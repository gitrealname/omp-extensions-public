import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeAlias } from "./paths";

export interface AliasSources {
	static: string | null;
	env: string;
	hubRegistry: boolean;
	msgRoot?: string;
}

export interface ResolvedAlias {
	alias: string | null;
	source: "static" | "env" | "hub" | "none";
}

interface RegistryEntry {
	aliases?: unknown;
}

function registryRoot(sources: AliasSources, env: Record<string, string | undefined>): string {
	return sources.msgRoot ?? env.MSG_INBOX_ROOT?.trim() ?? join(homedir(), ".omp", "agent", "msg");
}

function readRegistry(root: string): Record<string, RegistryEntry> | null {
	try {
		const data = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
		return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, RegistryEntry>) : null;
	} catch {
		return null;
	}
}

/** Return the session's alias only when no other session claims the same alias. */
function hubAlias(root: string, sessionId: string): string | null {
	const registry = readRegistry(root);
	if (!registry) return null;
	const own = registry[sessionId];
	if (!own || !Array.isArray(own.aliases)) return null;
	const candidates = own.aliases
		.filter((a): a is string => typeof a === "string")
		.map(a => normalizeAlias(a))
		.filter((a): a is string => !!a);
	if (candidates.length === 0) return null;
	for (const alias of candidates) {
		const contested = Object.entries(registry).some(
			([sid, entry]) =>
				sid !== sessionId &&
				Array.isArray(entry.aliases) &&
				entry.aliases.some(other => typeof other === "string" && normalizeAlias(other) === alias),
		);
		if (!contested) return alias;
	}
	return null;
}

export function resolveAlias(
	sources: AliasSources,
	sessionId: string,
	env: Record<string, string | undefined> = Bun.env,
): ResolvedAlias {
	const fixed = normalizeAlias(sources.static);
	if (fixed) return { alias: fixed, source: "static" };

	const fromEnv = normalizeAlias(env[sources.env]);
	if (fromEnv) return { alias: fromEnv, source: "env" };

	if (sources.hubRegistry) {
		const fromHub = hubAlias(registryRoot(sources, env), sessionId);
		if (fromHub) return { alias: fromHub, source: "hub" };
	}
	return { alias: null, source: "none" };
}
