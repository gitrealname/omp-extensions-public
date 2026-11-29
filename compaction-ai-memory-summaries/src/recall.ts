import type { AiMemoryClient } from "./client";
import { humanUtc, normalizeAlias, pathStamp } from "./paths";

export interface RecallArgs {
	alias?: string;
	session_id?: string;
	latest?: boolean;
	as_of?: string;
	full?: boolean;
	limit?: number;
}

export interface RecallHit {
	path: string;
	title?: string;
	snippet?: string;
	body?: string;
	workspace?: string;
	project?: string;
	stamp: string;
}

export interface RecallResult {
	scope: string;
	timezone: string;
	hits: RecallHit[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export function extractHits(data: unknown): RecallHit[] {
	const root = asRecord(data);
	const rows = [
		...(root && Array.isArray(root.hits) ? root.hits : []),
		...(root && Array.isArray(root.global_hits) ? root.global_hits : []),
	];
	const hits: RecallHit[] = [];
	for (const row of rows) {
		const r = asRecord(row);
		if (!r || typeof r.path !== "string") continue;
		const workspace = typeof r.workspace_name === "string" ? r.workspace_name : typeof r.workspace === "string" ? r.workspace : undefined;
		const project = typeof r.project_name === "string" ? r.project_name : typeof r.project === "string" ? r.project : undefined;
		hits.push({
			path: r.path,
			title: typeof r.title === "string" ? r.title : undefined,
			snippet: typeof r.snippet === "string" ? r.snippet : undefined,
			workspace,
			project,
			stamp: pathStamp(r.path),
		});
	}
	return hits;
}

export async function recall(
	client: AiMemoryClient,
	args: RecallArgs,
	context: {
		sessionId: string;
		alias: string | null;
		cwd: string;
		workspace?: string | null;
		anonymousProject?: string;
		timezone?: string;
	},
): Promise<RecallResult> {
	const sessionId = args.session_id?.trim() || (!args.alias ? context.sessionId : "");
	const alias = normalizeAlias(args.alias) ?? (!sessionId ? context.alias : null);
	const project = alias ?? context.anonymousProject ?? "_anonymous";
	const projectArgs = { workspace: context.workspace ?? "default", project };
	const limit = Math.min(Math.max(Math.floor(args.limit ?? 5), 1), 100);
	const query: Record<string, unknown> = {
		query: sessionId || "*",
		kind: "compaction-summary",
		limit: sessionId ? 100 : Math.min(limit * 4, 100),
	};
	let scope: string;
	if (sessionId) {
		query.global = true;
		scope = `session ${sessionId}`;
	} else {
		Object.assign(query, projectArgs);
		scope = `alias ${project}`;
	}
	if (args.as_of?.trim()) query.as_of = args.as_of.trim();

	const result = await client.call("memory_query", query, context.cwd, { timeoutMs: 30_000 });
	if (!result.ok) throw new Error(result.error ?? "memory_query failed");
	let hits = extractHits(result.data).sort((a, b) => b.stamp.localeCompare(a.stamp));
	if (sessionId) hits = hits.filter(h => h.path.split("/").includes(sessionId));
	if (args.as_of?.trim()) {
		const cutoff = args.as_of.trim().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
		hits = hits.filter(h => h.stamp && h.stamp <= cutoff);
	}
	if (args.latest) hits = hits.slice(0, 1);
	else hits = hits.slice(0, limit);

	if (args.full) {
		for (const hit of hits) {
			const target = hit.workspace && hit.project ? { workspace: hit.workspace, project: hit.project } : projectArgs;
			const page = await client.call("memory_read_page", { path: hit.path, ...target }, context.cwd);
			const root = asRecord(page.data);
			if (page.ok && root && typeof root.body === "string") hit.body = root.body;
		}
	}
	return { scope, timezone: context.timezone ?? "UTC", hits };
}

export function formatRecall(result: RecallResult): string {
	if (result.hits.length === 0) return `No compaction summaries for ${result.scope}.`;
	const lines = [`# Compaction summaries — ${result.scope}`, ""];
	for (const hit of result.hits) {
		const human = hit.stamp ? humanUtc(hit.stamp, result.timezone) : "";
		lines.push(`## ${hit.stamp || hit.path}${human ? ` (${human})` : ""}`);
		lines.push(`- path: ${hit.path}`);
		if (hit.title) lines.push(`- title: ${hit.title}`);
		if (hit.snippet) lines.push(`- excerpt: ${hit.snippet.replace(/\s+/g, " ").trim()}`);
		if (hit.body) {
			lines.push("", hit.body.trim(), "");
		}
	}
	return lines.join("\n");
}
