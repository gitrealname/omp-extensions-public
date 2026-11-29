import type { AiMemoryClient } from "./client";
import { ANONYMOUS, humanUtc, indexPath, localDateUtc } from "./paths";
import { extractHits } from "./recall";

export interface IndexResult {
	path: string;
	pages: number;
}

export async function refreshIndex(
	client: AiMemoryClient,
	alias: string | null,
	cwd: string,
	scope: { workspace?: string | null; project?: string | null } = {},
	timezone = "UTC",
): Promise<IndexResult> {
	const project = scope.project ?? alias ?? ANONYMOUS;
	const projectArgs = { workspace: scope.workspace ?? "default", project };
	const query = {
		query: "*",
		kind: "compaction-summary",
		path_prefix: "timeline/",
		limit: 100,
		...projectArgs,
	};
	const result = await client.call("memory_query", query, cwd, { timeoutMs: 30_000 });
	if (!result.ok) throw new Error(result.error ?? "memory_query failed");
	const hits = extractHits(result.data).sort((a, b) => b.stamp.localeCompare(a.stamp));
	const lines = [
		`# Compaction timeline — ${alias ?? "anonymous"}`,
		"",
		`generated_at: ${new Date().toISOString()}`,
		`timezone: ${timezone}`,
		"",
		"Reverse chronological. Each entry links to the full compaction summary.",
	];
	let currentDate = "";
	for (const hit of hits) {
		const date = localDateUtc(hit.stamp, timezone);
		if (date !== currentDate) {
			lines.push("", `## ${date}`, "");
			currentDate = date;
		}
		const link = hit.path.replace(/\.md$/, "");
		const when = hit.stamp ? `${hit.stamp.slice(0, 4)}-${hit.stamp.slice(4, 6)}-${hit.stamp.slice(6, 8)} ${hit.stamp.slice(9, 11)}:${hit.stamp.slice(11, 13)}Z` : hit.path;
		const human = hit.stamp ? humanUtc(hit.stamp, timezone) : "";
		lines.push(`- ${when}${human ? ` (${human})` : ""} — [[${link}]]${hit.title ? ` — ${hit.title}` : ""}`);
	}
	const path = indexPath();
	const body = lines.join("\n");
	const written = await client.call(
		"memory_write_page",
		{
			path,
			title: `Compaction timeline — ${alias ?? "anonymous"}`,
			kind: "compaction-index",
			tags: ["compaction", "index", ...(alias ? [`alias:${alias}`] : [])],
			body,
			...projectArgs,
		},
		cwd,
	);
	if (!written.ok) throw new Error(written.error ?? "memory_write_page failed");
	return { path, pages: hits.length };
}
