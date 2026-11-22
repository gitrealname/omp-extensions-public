/**
 * mdreview extension — thin backward-compatible wrapper over Plannotator.
 *
 * Registers one command, `/mdreview`, and forwards it to the Plannotator
 * pi-extension's annotation flow:
 *
 *   /mdreview <file.md> [--gate] [--json]
 *
 * The wrapper owns no HTTP server, no HTML and no chat sidebar. It parses the
 * legacy argument surface, validates the path, then calls Plannotator's
 * `openMarkdownAnnotation` exactly like Plannotator's own
 * `/plannotator-annotate` command does. Feedback reaches the agent through
 * `pi.sendUserMessage`, so the turn-starting behaviour matches the old
 * `/mdreview` extension.
 *
 * Plannotator lives in a separate package, so it is loaded lazily through an
 * absolute file URL. Nothing is imported at extension load time: a missing or
 * unbuilt Plannotator degrades to a command-time error, never a load failure.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";

// ── Usage ─────────────────────────────────────────────────────────────────────

const USAGE = [
	"Usage:",
	"  /mdreview <file.md> [--gate] [--json]",
	"  /mdreview --help",
	"",
	"Open a markdown file in the Plannotator browser annotation UI.",
	"  --gate   hold the agent turn until the review is approved",
	"  --json   accepted for compatibility; feedback goes to the agent, not stdout",
	"",
	"Full Plannotator command surface:",
	"  /plannotator-plan-mode                                 toggle plan mode",
	"  /plannotator-annotate <file.md | file.html | url | folder/> [--gate] [--json]",
	"  /plannotator-review [--git | --gitbutler] [--base <ref>]  review current changes or a PR",
	"  /plannotator-last [--gate]                             annotate the last assistant message",
	"  /plannotator-inbox                                     open the Plannotator Inbox",
].join("\n");

// ── Plannotator module surface ────────────────────────────────────────────────

interface AnnotateResult {
	feedback: string;
	exit?: boolean;
	approved?: boolean;
}

interface PlannotatorBrowserModule {
	hasPlanBrowserHtml(): boolean;
	getStartupErrorMessage(err: unknown): string;
	openMarkdownAnnotation(
		ctx: unknown,
		filePath: string,
		markdown: string,
		mode: "annotate",
		folderPath?: string,
		sourceInfo?: string,
		sourceConverted?: boolean,
		gate?: boolean,
	): Promise<AnnotateResult>;
}

interface PlannotatorPromptsModule {
	getAnnotateFileFeedbackPrompt(
		runtime: string,
		config: unknown,
		vars: Record<string, string | undefined>,
	): string;
}

interface PlannotatorConfigModule {
	loadConfig(): unknown;
}

interface PlannotatorRuntime {
	hasPlanBrowserHtml(): boolean;
	getStartupErrorMessage(err: unknown): string;
	openMarkdownAnnotation(
		ctx: unknown,
		filePath: string,
		markdown: string,
		mode: "annotate",
		folderPath?: string,
		sourceInfo?: string,
		sourceConverted?: boolean,
		gate?: boolean,
	): Promise<AnnotateResult>;
	getAnnotateFileFeedbackPrompt(
		runtime: string,
		config: unknown,
		vars: Record<string, string | undefined>,
	): string;
	loadConfig(): unknown;
}

const PLANNOTATOR_ENV = "MDREVIEW_PLANNOTATOR_DIR";
const PLANNOTATOR_DEFAULT_DIR = "C:/Users/common/.omp/plugins/node_modules/@plannotator/pi-extension";

// ── Plannotator loading ───────────────────────────────────────────────────────

function plannotatorCandidates(): string[] {
	const moduleDir = dirname(fileURLToPath(import.meta.url));
	const fromEnv = (process.env[PLANNOTATOR_ENV] ?? "").trim();
	return [
		fromEnv,
		// <repo>/omp-extensions-public/mdreview/src → official npm install
		"C:/Users/common/.omp/plugins/node_modules/@plannotator/pi-extension",
		PLANNOTATOR_DEFAULT_DIR,
	].filter((candidate) => candidate.length > 0);
}

function findPlannotatorDir(): string | null {
	for (const candidate of plannotatorCandidates()) {
		if (!existsSync(candidate)) continue;
		if (existsSync(join(candidate, "plannotator-browser.ts"))) return candidate;
		// Allow the override to point straight at the module file.
		if (/\.ts$/i.test(candidate) && existsSync(candidate)) return dirname(candidate);
	}
	return null;
}

async function importPlannotator(): Promise<PlannotatorRuntime> {
	const dir = findPlannotatorDir();
	if (!dir) {
		throw new Error(
			`plannotator pi-extension not found (looked for ${plannotatorCandidates().join(", ")}). ` +
				`Set ${PLANNOTATOR_ENV} to its directory or register it in settings.json.`,
		);
	}
	if (!existsSync(join(dir, "generated", "prompts.ts"))) {
		throw new Error(
			`plannotator is not built (${join(dir, "generated")} missing). Run 'bash vendor.sh' or 'bun run build' in ${dir}.`,
		);
	}

	const [browser, prompts, config] = (await Promise.all([
		import(pathToFileURL(join(dir, "plannotator-browser.ts")).href),
		import(pathToFileURL(join(dir, "generated", "prompts.ts")).href),
		import(pathToFileURL(join(dir, "generated", "config.ts")).href),
	])) as [PlannotatorBrowserModule, PlannotatorPromptsModule, PlannotatorConfigModule];

	return {
		hasPlanBrowserHtml: () => browser.hasPlanBrowserHtml(),
		getStartupErrorMessage: (err) => browser.getStartupErrorMessage(err),
		openMarkdownAnnotation: (ctx, filePath, markdown, mode, folderPath, sourceInfo, sourceConverted, gate) =>
			browser.openMarkdownAnnotation(ctx, filePath, markdown, mode, folderPath, sourceInfo, sourceConverted, gate),
		getAnnotateFileFeedbackPrompt: (runtime, plannotatorConfig, vars) =>
			prompts.getAnnotateFileFeedbackPrompt(runtime, plannotatorConfig, vars),
		loadConfig: () => config.loadConfig(),
	};
}

let runtimePromise: Promise<PlannotatorRuntime> | null = null;

/** Cached, but retried after a failure so a later build of plannotator is picked up. */
function loadPlannotator(): Promise<PlannotatorRuntime> {
	runtimePromise ??= importPlannotator().catch((err: unknown) => {
		runtimePromise = null;
		throw err;
	});
	return runtimePromise;
}

// ── Argument parsing ──────────────────────────────────────────────────────────

interface ParsedArgs {
	help: boolean;
	gate: boolean;
	json: boolean;
	positionals: string[];
	unknown: string[];
}

function parseArgs(raw: string): ParsedArgs {
	const positionals: string[] = [];
	const unknown: string[] = [];
	let help = false;
	let gate = false;
	let json = false;

	for (const token of (raw ?? "").trim().split(/\s+/).filter(Boolean)) {
		if (token === "--help" || token === "-h") help = true;
		else if (token === "--gate") gate = true;
		else if (token === "--json") json = true;
		else if (token.startsWith("-")) unknown.push(token);
		else positionals.push(token);
	}

	return { help, gate, json, positionals, unknown };
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

// ── Extension ─────────────────────────────────────────────────────────────────

export default function mdreviewExtension(pi: ExtensionAPI): void {
	pi.registerCommand("mdreview", {
		description: "Open a markdown file in the Plannotator browser annotation UI",
		handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
			const parsed = parseArgs(args);

			if (parsed.help) {
				ctx.ui.notify(USAGE, "info");
				return;
			}
			if (parsed.unknown.length > 0) {
				ctx.ui.notify(`mdreview: unknown option(s): ${parsed.unknown.join(" ")}\n\n${USAGE}`, "error");
				return;
			}

			// Legacy syntax took the whole remainder as the path; joining keeps
			// unquoted paths with spaces working.
			const rawPath = parsed.positionals.join(" ").trim();
			if (!rawPath) {
				ctx.ui.notify(USAGE, "error");
				return;
			}

			const absolutePath = resolve(ctx.cwd, rawPath);
			if (!existsSync(absolutePath)) {
				ctx.ui.notify(`mdreview: file not found: ${absolutePath}`, "error");
				return;
			}
			if (!/\.(md|mdx)$/i.test(absolutePath)) {
				ctx.ui.notify(`mdreview: expected a .md or .mdx file: ${absolutePath}`, "error");
				return;
			}

			let markdown: string;
			try {
				markdown = readFileSync(absolutePath, "utf-8");
			} catch (err) {
				ctx.ui.notify(`mdreview: cannot read file: ${errorMessage(err)}`, "error");
				return;
			}

			let plannotator: PlannotatorRuntime;
			try {
				plannotator = await loadPlannotator();
			} catch (err) {
				ctx.ui.notify(`mdreview: ${errorMessage(err)}`, "error");
				return;
			}

			if (!plannotator.hasPlanBrowserHtml()) {
				ctx.ui.notify(
					"mdreview: annotation UI not available. Run 'bun run build' in the plannotator pi-extension directory.",
					"error",
				);
				return;
			}

			ctx.ui.notify(`Opening annotation UI for ${rawPath}...`, "info");

			try {
				const result = await plannotator.openMarkdownAnnotation(
					ctx,
					absolutePath,
					markdown,
					"annotate",
					undefined,
					undefined,
					false,
					parsed.gate,
				);

				if (result.approved) {
					ctx.ui.notify("Annotation approved.", "info");
				} else if (result.exit) {
					ctx.ui.notify("Annotation session closed.", "info");
				} else if (result.feedback.trim()) {
					pi.sendUserMessage(
						plannotator.getAnnotateFileFeedbackPrompt("pi", plannotator.loadConfig(), {
							fileHeader: "File",
							filePath: absolutePath,
							feedback: result.feedback,
						}),
					);
				} else {
					ctx.ui.notify("Annotation closed (no feedback).", "info");
				}
			} catch (err) {
				ctx.ui.notify(
					`mdreview: failed to start annotation UI: ${plannotator.getStartupErrorMessage(err)}`,
					"error",
				);
			}
		},
	});
}