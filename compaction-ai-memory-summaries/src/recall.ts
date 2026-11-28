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
	const rows = root && Array.isArray(root.hits) ? root.hits : [];
	const hits: RecallHit[] = [];
	for (const row of rows) {
		const r = asRecord(row);
		if (!r || typeof r.path !== "string") continue;
		hits.push({
			path: r.path,
			title: typeof r.title === "string" ? r.title : undefined,
			snippet: typeof r.snippet === "string" ? r.snippet : undefined,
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
		project?: string | null;
		timezone?: string;
	},
): Promise<RecallResult> {
	const sessionId = args.session_id?.trim() || (!args.alias ? context.sessionId : "");
	const alias = normalizeAlias(args.alias) ?? (!sessionId ? context.alias : null);
	const limit = Math.min(Math.max(Math.floor(args.limit ?? 5), 1), 100);
	const query: Record<string, unknown> = {
		query: "*",
		kind: "compaction-summary",
		limit: Math.min(limit * 4, 100),
	};
	const projectArgs = context.project
		? { workspace: context.workspace ?? "default", project: context.project }
		: {};
	Object.assign(query, projectArgs);
	let scope: string;
	if (sessionId) {
		query.tag = `session:${sessionId}`;
		scope = `session ${sessionId}`;
	} else if (alias) {
		query.path_prefix = `compactions/${alias}/`;
		scope = `alias ${alias}`;
	} else {
		scope = `session ${context.sessionId}`;
		query.tag = `session:${context.sessionId}`;
	}
	if (context.project) scope = `${context.project}/${scope}`;
	if (args.as_of?.trim()) query.as_of = args.as_of.trim();

	const result = await client.call("memory_query", query, context.cwd, { timeoutMs: 30_000 });
	if (!result.ok) throw new Error(result.error ?? "memory_query failed");
	let hits = extractHits(result.data).sort((a, b) => b.stamp.localeCompare(a.stamp));
	if (args.as_of?.trim()) {
		const cutoff = args.as_of.trim().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
		hits = hits.filter(h => h.stamp && h.stamp <= cutoff);
	}
	if (args.latest) hits = hits.slice(0, 1);
	else hits = hits.slice(0, limit);

	if (args.full) {
		for (const hit of hits) {
			const page = await client.call("memory_read_page", { path: hit.path, ...projectArgs }, context.cwd);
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
