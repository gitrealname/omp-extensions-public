import type { AiMemoryClient } from "./client";
import { ANONYMOUS, indexPath } from "./paths";
import { extractHits } from "./recall";

export interface IndexResult {
	path: string;
	pages: number;
}

export async function refreshIndex(
	client: AiMemoryClient,
	alias: string | null,
	cwd: string,
): Promise<IndexResult> {
	const compartment = alias ?? ANONYMOUS;
	const query = {
		query: "*",
		kind: "compaction-summary",
		path_prefix: `compactions/${compartment}/`,
		limit: 100,
	};
	const result = await client.call("memory_query", query, cwd, { timeoutMs: 30_000 });
	if (!result.ok) throw new Error(result.error ?? "memory_query failed");
	const hits = extractHits(result.data).sort((a, b) => b.stamp.localeCompare(a.stamp));
	const lines = [
		`# Compaction timeline — ${alias ?? "anonymous"}`,
		"",
		`generated_at: ${new Date().toISOString()}`,
		"",
		"Reverse chronological. Each entry links to the full compaction summary.",
		"",
	];
	for (const hit of hits) {
		const link = hit.path.replace(/\.md$/, "");
		const when = hit.stamp ? `${hit.stamp.slice(0, 4)}-${hit.stamp.slice(4, 6)}-${hit.stamp.slice(6, 8)} ${hit.stamp.slice(9, 11)}:${hit.stamp.slice(11, 13)}Z` : hit.path;
		lines.push(`- ${when} — [[${link}]]${hit.title ? ` — ${hit.title}` : ""}`);
	}
	const path = indexPath(alias);
	const body = lines.join("\n");
	const written = await client.call(
		"memory_write_page",
		{
			path,
			title: `Compaction timeline — ${alias ?? "anonymous"}`,
			kind: "compaction-index",
			tags: ["compaction", "index", ...(alias ? [`alias:${alias}`] : [])],
			body,
		},
		cwd,
	);
	if (!written.ok) throw new Error(written.error ?? "memory_write_page failed");
	return { path, pages: hits.length };
}
