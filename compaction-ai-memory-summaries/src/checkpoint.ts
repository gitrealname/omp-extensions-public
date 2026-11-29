import type { AiMemoryClient } from "./client";
import { humanUtc } from "./paths";
import { recall } from "./recall";

export interface Checkpoint {
	alias: string;
	workspace: string;
	path: string;
	timestamp: string;
	timezone: string;
	cwd: string;
	abstract: string;
}

/** True when the loaded session already carries real conversation. */
export function hasConversationalHistory(entries: readonly unknown[]): boolean {
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		const row = entry as { type?: unknown; message?: { role?: unknown } };
		if (row.type !== "message") continue;
		if (row.message?.role === "user" || row.message?.role === "assistant") return true;
	}
	return false;
}

export function isFreshSession(ctx: any): boolean {
	try {
		const entries = ctx?.sessionManager?.getEntries?.();
		return Array.isArray(entries) && !hasConversationalHistory(entries);
	} catch {
		return false;
	}
}

function pageCwd(body: string): string {
	const match = /^\|\s*cwd\s*\|\s*(.*?)\s*\|$/m.exec(body);
	return match?.[1]?.trim() || "";
}

export async function loadCheckpoint(
	client: AiMemoryClient,
	alias: string,
	cwd: string,
	scope: { workspace: string; project: string },
	timezone: string,
): Promise<Checkpoint | null> {
	const found = await recall(
		client,
		{ alias, latest: true },
		{ sessionId: "", alias, cwd, workspace: scope.workspace, anonymousProject: scope.project, timezone },
	);
	const hit = found.hits[0];
	if (!hit) return null;
	const read = await client.call(
		"memory_read_page",
		{ path: hit.path, workspace: scope.workspace, project: scope.project },
		cwd,
	);
	let abstract = hit.snippet?.replace(/\s+/g, " ").trim() ?? "";
	let pageCwdValue = "";
	if (read.ok) {
		const page = read.data as { body?: unknown; frontmatter?: { abstract?: unknown } } | undefined;
		if (typeof page?.frontmatter?.abstract === "string") abstract = page.frontmatter.abstract.trim();
		if (typeof page?.body === "string") pageCwdValue = pageCwd(page.body);
	}
	return {
		alias,
		workspace: scope.workspace,
		path: hit.path,
		timestamp: hit.stamp,
		timezone,
		cwd: pageCwdValue,
		abstract,
	};
}

export function buildCheckpointText(cp: Checkpoint, maxChars: number): string {
	const human = cp.timestamp ? humanUtc(cp.timestamp, cp.timezone) : "";
	const readArgs = JSON.stringify({ path: cp.path, workspace: cp.workspace, project: cp.alias });
	const lines = [
		"[COMPACTION CHECKPOINT]",
		`Alias: ${cp.alias}`,
		`Compacted: ${cp.timestamp || "unknown"}${human ? ` (${human} ${cp.timezone})` : ""}`,
		cp.cwd ? `CWD at compaction: ${cp.cwd}` : "",
		`Read: memory_read_page ${readArgs}`,
		cp.abstract ? `Last known state: ${cp.abstract}` : "",
		"",
		"This checkpoint is from an earlier session with this alias. Read it before acting, then verify against the current tree.",
	].filter(line => line !== "");
	let text = lines.join("\n");
	if (text.length > maxChars) text = `${text.slice(0, Math.max(0, maxChars - 20)).trimEnd()}\n[checkpoint truncated]`;
	return text;
}
