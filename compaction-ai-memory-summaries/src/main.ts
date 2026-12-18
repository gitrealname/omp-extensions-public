import { Type } from "@sinclair/typebox";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { buildRecord, buildShakeRecord, isShakeEntry, newShakeEntriesFor, pageArgs } from "./capture";
import { buildCheckpointText, isFreshSession, loadCheckpoint } from "./checkpoint";
import { CliClient } from "./client";
import { type Config, loadConfig } from "./config";
import { resolveAlias } from "./identity";
import { refreshIndex } from "./timeline";
import { enqueuePending, flushPending } from "./pending";
import { isValidTimezone, normalizeAlias } from "./paths";
import { formatRecall, recall } from "./recall";

const VERSION = "0.1.0";

interface SessionState {
	hash: string;
}

export default function compactionLedger(pi: ExtensionAPI): void {
	const loaded = loadConfig();
	const cfg: Config = loaded.config;
	const log = (message: string) => pi.logger?.debug?.(`[compaction-ledger] ${message}`);
	if (loaded.error) pi.logger?.warn?.(`[compaction-ledger] config ${loaded.path}: ${loaded.error}`);
	if (!isValidTimezone(cfg.timezone)) {
		pi.logger?.warn?.(`[compaction-ledger] invalid timezone ${cfg.timezone}; falling back to UTC`);
	}
	if (!cfg.enabled) {
		log("disabled by config");
		return;
	}

	const client = new CliClient(cfg);
	const state = new Map<string, SessionState>();
	const shakeSeen = new Map<string, Set<string>>();
	const loadedAt = Date.now();
	let injectCheckpoint = false;

	const sessionIdOf = (ctx: any): string => {
		try {
			return ctx?.sessionManager?.getSessionId?.() ?? "unknown-session";
		} catch {
			return "unknown-session";
		}
	};

	const aliasOf = (ctx: any): string | null =>
		resolveAlias({ ...cfg.alias, hubRegistry: cfg.alias.hubRegistry }, sessionIdOf(ctx)).alias;

	const writeRecord = async (record: ReturnType<typeof buildRecord>, ctx: any): Promise<boolean> => {
		if (!record) return false;
		const args = pageArgs(record, cfg);
		// ai-memory accepts only causes/fixes/contradicts; compaction order comes from the path stamp.
		const result = await client.call("memory_write_page", args, ctx.cwd);
		if (!result.ok) {
			pi.logger?.warn?.(`[compaction-ledger] write failed for ${record.path}: ${result.error}; queued in pending writes`);
			enqueuePending(cfg, { tool: "memory_write_page", args, cwd: ctx.cwd });
			return false;
		}
		log(`wrote ${record.path}`);
		return true;
	};

	const handleCompact = async (event: any, ctx: any): Promise<void> => {
		if (!cfg.includeSubagents && ctx?.agent?.kind === "sub") return;
		const entry = event?.compactionEntry;
		if (!entry) return;
		const sessionId = sessionIdOf(ctx);
		const alias = aliasOf(ctx);
		if (cfg.requireAlias && !alias) {
			pi.logger?.warn?.(`[compaction-ledger] no alias for ${sessionId}; skipped because requireAlias is set`);
			return;
		}
		const record = buildRecord(entry, sessionId, alias, ctx.cwd, cfg);
		if (!record) return;
		const previous = state.get(sessionId);
		if (previous?.hash === record.hash) {
			log(`duplicate summary for ${sessionId}; skipped`);
			return;
		}
		if (await writeRecord(record, ctx)) state.set(sessionId, { hash: record.hash });
	};

	let scanningShakes = false;
	const scanShakes = async (ctx: any): Promise<void> => {
		if (scanningShakes) return;
		if (!cfg.includeSubagents && ctx?.agent?.kind === "sub") return;
		scanningShakes = true;
		try {
			const entries = ctx?.sessionManager?.getEntries?.();
			if (!Array.isArray(entries)) return;
			const sessionId = sessionIdOf(ctx);
			let seen = shakeSeen.get(sessionId);
			if (!seen) {
				seen = new Set<string>();
				shakeSeen.set(sessionId, seen);
			}
			// Entries older than loadedAt only seed `seen`, so a fresh process never backfills history.
			for (const entry of newShakeEntriesFor(entries, seen, loadedAt)) {
				const id = typeof entry.id === "string" ? entry.id : "";
				if (id) seen.add(id);
				const alias = aliasOf(ctx);
				if (cfg.requireAlias && !alias) {
					pi.logger?.warn?.(`[compaction-ledger] no alias for ${sessionId}; skipped shake because requireAlias is set`);
					continue;
				}
				const record = buildShakeRecord(entry, sessionId, alias, ctx.cwd ?? "", cfg);
				if (record) await writeRecord(record, ctx);
			}
		} catch (error) {
			pi.logger?.warn?.(`[compaction-ledger] shake capture failed: ${String(error)}`);
		} finally {
			scanningShakes = false;
		}
	};

	let retryTimer: ReturnType<typeof setInterval> | undefined;
	let flushing = false;
	const flush = async (): Promise<void> => {
		if (flushing) return;
		flushing = true;
		try {
			const result = await flushPending(client, cfg);
			if (result.delivered > 0) log(`pending writes flushed: ${result.delivered} delivered, ${result.pending} pending`);
		} catch (error) {
			log(`pending write flush failed: ${String(error)}`);
		} finally {
			flushing = false;
		}
	};

	pi.on("session_start", (_event, ctx) => {
		injectCheckpoint = cfg.startupCheckpoint.enabled && isFreshSession(ctx);
		void flush();
		void scanShakes(ctx);
	});
	pi.on("session_clear", () => {
		injectCheckpoint = cfg.startupCheckpoint.enabled;
	});
	pi.on("session_switch", (_event, ctx) => {
		injectCheckpoint = cfg.startupCheckpoint.enabled && isFreshSession(ctx);
		void scanShakes(ctx);
	});
	pi.on("auto_compaction_end", (event, ctx) => {
		if (event?.action === "shake" || event?.action === "spotlight") void scanShakes(ctx);
	});
	pi.on("agent_end", (_event, ctx) => {
		void scanShakes(ctx);
	});
	if (cfg.pending.enabled && cfg.pending.retryIntervalMs > 0) {
		retryTimer = setInterval(() => void flush(), cfg.pending.retryIntervalMs);
		retryTimer.unref?.();
	}
	pi.on("session_shutdown", () => {
		if (retryTimer) clearInterval(retryTimer);
		retryTimer = undefined;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!injectCheckpoint || !cfg.startupCheckpoint.enabled) return;
		if (event.reason !== "prompt") return;
		if (ctx?.agent?.kind === "sub") return;
		const alias = aliasOf(ctx);
		if (!alias && !cfg.startupCheckpoint.includeAnonymous) return;
		injectCheckpoint = false;
		const project = alias ?? cfg.anonymousProject;
		try {
			const checkpoint = await loadCheckpoint(
				client,
				project,
				ctx.cwd,
				{ workspace: cfg.workspace ?? "default", project },
				cfg.timezone,
			);
			if (!checkpoint) return;
			return {
				message: {
					customType: "compaction-checkpoint",
					content: buildCheckpointText(checkpoint, cfg.startupCheckpoint.maxChars),
					display: false,
				},
			};
		} catch (error) {
			pi.logger?.warn?.(`[compaction-ledger] startup checkpoint failed: ${String(error)}`);
		}
	});

	pi.on("session_compact", async (event, ctx) => {
		try {
			await handleCompact(event, ctx);
		} catch (error) {
			pi.logger?.warn?.(`[compaction-ledger] compact capture failed: ${String(error)}`);
		}
	});

	pi.registerTool({
		name: "compaction_recall",
		label: "Recall compaction summaries",
		description:
			"Recall saved OMP compaction summaries for an alias or a session, newest first. Uses `latest` for the current belief and `as_of` for a point-in-time view.",
		approval: "read",
		parameters: Type.Object({
			alias: Type.Optional(Type.String({ description: "alias project, e.g. `foo`" })),
			session_id: Type.Optional(Type.String({ description: "exact session id; spans all alias projects" })),
			latest: Type.Optional(Type.Boolean({ description: "return only the newest summary" })),
			as_of: Type.Optional(Type.String({ description: "ISO timestamp cutoff (page write time)" })),
			full: Type.Optional(Type.Boolean({ description: "include full summary bodies" })),
			limit: Type.Optional(Type.Number({ description: "maximum summaries (default 5)" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const sessionId = sessionIdOf(ctx);
			try {
				const result = await recall(
					client,
					{
						alias: params.alias,
						session_id: params.session_id,
						latest: params.latest,
						as_of: params.as_of,
						full: params.full,
						limit: params.limit,
					},
					{
						sessionId,
						alias: aliasOf(ctx),
						cwd: ctx.cwd,
						workspace: cfg.workspace,
						anonymousProject: cfg.anonymousProject,
						timezone: cfg.timezone,
					},
				);
				return { content: [{ type: "text", text: formatRecall(result) }], details: result };
			} catch (error) {
				return { content: [{ type: "text", text: `compaction_recall failed: ${String(error)}` }], isError: true };
			}
		},
	});

	pi.registerTool({
		name: "compaction_index",
		label: "Build compaction timeline",
		description:
			"Generate or refresh `INDEX.md` in the alias project, a reverse-chronological clickable timeline of compaction summaries for that alias.",
		approval: "write",
		parameters: Type.Object({
			alias: Type.Optional(Type.String({ description: "alias project; defaults to the current session alias" })),
			anonymous: Type.Optional(Type.Boolean({ description: "build the `_anonymous` timeline instead of an alias one" })),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const alias = normalizeAlias(params.alias) ?? aliasOf(ctx);
			if (!alias && !params.anonymous) {
				return {
					content: [{ type: "text", text: "No alias for this session. Pass `alias`, or set `anonymous: true`." }],
					isError: true,
				};
			}
			try {
				const result = await refreshIndex(
					client,
					alias,
					ctx.cwd,
					{ workspace: cfg.workspace, project: alias ?? cfg.anonymousProject },
					cfg.timezone,
				);
				return {
					content: [{ type: "text", text: `Updated ${result.path} with ${result.pages} compaction page(s).` }],
					details: result,
				};
			} catch (error) {
				return { content: [{ type: "text", text: `compaction_index failed: ${String(error)}` }], isError: true };
			}
		},
	});

	log(`loaded v${VERSION} (config=${loaded.path})`);
}
