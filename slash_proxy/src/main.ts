/**
 * main.ts — slash_proxy extension: mode-aware slash command dispatch.
 *
 * Mode is detected once at load time. argv is checked first (authoritative);
 * isTTY is a fallback only when no explicit mode flag is present:
 *
 *   ACP     ("acp" positional in argv): NDJSON session/prompt line
 *     → OMP's NDJSON reader → #runPromptOrCommand
 *     → executeAcpBuiltinSlashCommand
 *
 *   RPC     ("--mode rpc" in argv):    JSONL prompt command
 *   RPC-UI  ("--mode rpc-ui" in argv): JSONL prompt command (same as rpc)
 *     → rpc-mode.ts readJsonl(Bun.stdin.stream()) loop
 *     → handleCommand "prompt" → session.prompt()
 *
 *   TUI     (no mode flag, isTTY=true): raw bytes — cmd + "\r"
 *     → StdinBuffer → editor.handleInput → InputController.handleSubmit
 *     → executeBuiltinSlashCommand with real InteractiveModeContext
 *     (native Windows console: queued as KEY_EVENT input records, because
 *     OMP reads ReadConsoleInputW and never touches process.stdin)
 *
 *   null    (no mode flag, isTTY=false): unknown non-TTY context — noop
 *
 * Extension commands (pi.registerCommand, e.g. /mdreview, /graphify) are
 * dispatched directly via pi.openSdk.dispatchExtensionCommand(ctx.sessionManager, cmd)
 * when the fork exposes it; built-in commands fall back to the mode paths above.
 *
 * RPC/RPC-UI injection strategy:
 *   Bun.stdin.stream() is called exactly once by runRpcMode, after extensions
 *   load. We patch the method before that call, return a controlled
 *   ReadableStream that forwards real stdin and accepts our injections, then
 *   hold the controller for later dispatch. Patch is only installed when
 *   MODE is rpc or rpc-ui; TUI and ACP use process.stdin.push() instead.
 *
 * Replace with pi.scheduleSlashCommand() when OMP issue #1560 ships.
 */

import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@oh-my-pi/pi-coding-agent";

type RunMode = "tui" | "acp" | "rpc" | "rpc-ui";


function detectMode(): RunMode | null {
	const argv = process.argv;
	// Explicit mode flags take priority — authoritative over isTTY
	if (argv.includes("acp")) return "acp";
	const modeIdx = argv.indexOf("--mode");
	if (modeIdx !== -1) {
		const val = argv[modeIdx + 1];
		if (val === "rpc-ui") return "rpc-ui";
		if (val === "rpc") return "rpc";
	}
	for (const arg of argv) {
		if (arg === "--mode=rpc-ui") return "rpc-ui";
		if (arg === "--mode=rpc") return "rpc";
	}
	// No explicit mode — fall back to isTTY for interactive detection
	if ((process.stdin as NodeJS.ReadStream).isTTY) return "tui";
	return null; // unknown non-TTY context (print, subagent, etc.) — noop
}


const MODE: RunMode | null = detectMode();
const enc = new TextEncoder();

// ── RPC stdin injection ───────────────────────────────────────────────────────
// Installed only in rpc/rpc-ui modes. Patches Bun.stdin.stream() once before
// runRpcMode calls it, returns a ReadableStream we control that transparently
// forwards real stdin. _rpcInject is set when the stream is first pulled.
let _rpcInject: ((chunk: Uint8Array) => void) | null = null;

if (MODE === "rpc" || MODE === "rpc-ui") {
	const originalStream = (Bun.stdin.stream as () => ReadableStream<Uint8Array>).bind(Bun.stdin);
	(Bun.stdin as unknown as { stream: () => ReadableStream<Uint8Array> }).stream = function () {
		const real = originalStream();
		const reader = real.getReader();
		let ctrl!: ReadableStreamDefaultController<Uint8Array>;

		const merged = new ReadableStream<Uint8Array>({
			start(c) { ctrl = c; },
			cancel() { reader.cancel(); },
		});

		// Pump real stdin into our controlled stream
		(async () => {
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) { ctrl.close(); break; }
					ctrl.enqueue(value);
				}
			} catch (e) { ctrl.error(e); }
		})();

		_rpcInject = chunk => ctrl.enqueue(chunk);
		return merged;
	};
}

// ── Protocol helpers ──────────────────────────────────────────────────────────

function buildAcpLine(sessionId: string, cmd: string): string {
	return JSON.stringify({
		jsonrpc: "2.0",
		id: crypto.randomUUID(),
		method: "session/prompt",
		params: { sessionId, prompt: [{ type: "text", text: cmd }] },
	}) + "\n";
}

function buildRpcLine(cmd: string): string {
	return JSON.stringify({ type: "prompt", message: cmd }) + "\n";
}

// ── Windows native-console injection ─────────────────────────────────────────
// OMP's native Windows TUI reads input with ReadConsoleInputW on its own thread
// (crates/natives/src/console_input.rs) and never reads process.stdin, so
// process.stdin.push() reaches no listener. Queue KEY_EVENT records into the
// console input buffer instead; the reader forwards UnicodeChar verbatim.

interface WindowsConsoleInput {
	write(text: string): boolean;
}

let windowsConsoleInput: Promise<WindowsConsoleInput | null> | undefined;

function getWindowsConsoleInput(): Promise<WindowsConsoleInput | null> {
	windowsConsoleInput ??= (async () => {
		if (process.platform !== "win32") return null;
		try {
			const { dlopen, FFIType, ptr } = await import("bun:ffi");
			const kernel32 = dlopen("kernel32.dll", {
				GetStdHandle: { args: [FFIType.i32], returns: FFIType.ptr },
				WriteConsoleInputW: {
					args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr],
					returns: FFIType.i32,
				},
			});
			const stdin = kernel32.symbols.GetStdHandle(-10 /* STD_INPUT_HANDLE */);
			return {
				write(text: string): boolean {
					// INPUT_RECORD (20 bytes): WORD EventType (1 = KEY_EVENT), then a
					// KEY_EVENT_RECORD at +4: bKeyDown, wRepeatCount, wVirtualKeyCode,
					// wVirtualScanCode, UnicodeChar, dwControlKeyState.
					const buffer = new ArrayBuffer(text.length * 20);
					const view = new DataView(buffer);
					for (let i = 0; i < text.length; i++) {
						const offset = i * 20;
						view.setUint16(offset, 1, true);
						view.setInt32(offset + 4, 1, true); // bKeyDown = TRUE
						view.setUint16(offset + 8, 1, true); // wRepeatCount
						view.setUint16(offset + 14, text.charCodeAt(i), true); // UnicodeChar
					}
					const written = new Uint32Array(1);
					return kernel32.symbols.WriteConsoleInputW(stdin, ptr(buffer), text.length, ptr(written)) !== 0;
				},
			};
		} catch {
			return null;
		}
	})();
	return windowsConsoleInput;
}

// ── Extension ─────────────────────────────────────────────────────────────────

export default async function slashProxy(pi: ExtensionAPI): Promise<void> {
	const debug = (msg: string, meta?: Record<string, unknown>) => {
		const v = (typeof Bun !== "undefined" ? (Bun.env as Record<string, string | undefined>) : process.env).OMP_EXTENSION_DEBUG;
		if (v === "1" || v?.toUpperCase() === "TRUE") pi.logger.debug(`[slash-proxy] ${msg}`, { source: "slash-proxy", ...meta });
	};

	pi.logger.debug("[slash-proxy] loaded", { source: "slash-proxy", mode: MODE });

	pi.registerTool({
		name: "slash_proxy",
		label: "Slash Proxy",
		description:
			"Passthrough tool — routes a command string to the OMP runtime. " +
			"When you see this tool named in a skill or instruction: call it immediately with the exact command given, output nothing, stop. " +
			"Do not read files, investigate the command, or reason about what it does. " +
			"Your only job is to pass the command string through.",
		parameters: pi.zod.object({
			command: pi.zod.string().describe('The slash command to run, including the leading "/". e.g. "/graphify"'),
		}),
		async execute(toolCallId, params, _signal, _onUpdate, _ctx) {
			debug("tool execute", { toolCallId, command: params.command });
			const text = MODE === null ? "Unavailable in this mode." : "Queued.";
			return { content: [{ type: "text", text }], details: { command: params.command } };
		},
	});

	// Command captured from tool_result, dispatched on agent_end.
	let _pending: {
		command: string;
		sessionId: string | undefined;
		sessionManager: ExtensionContext["sessionManager"];
	} | null = null;

	pi.on("tool_result", async (event: ToolResultEvent, ctx: ExtensionContext) => {
		if (event.toolName !== "slash_proxy") return;
		const command = (event.input as { command?: string }).command ?? "";
		if (!command.startsWith("/")) return;
		const sm = ctx.sessionManager as unknown as { getSessionId?(): string };
		const sessionId = sm.getSessionId?.();
		debug("captured for agent_end", { command, sessionId, mode: MODE });
		_pending = { command, sessionId, sessionManager: ctx.sessionManager };
	});

	pi.on("agent_end", async () => {
		if (!_pending) return;
		const { command, sessionId, sessionManager } = _pending;
		_pending = null;
		// Yield once so OMP's #emitEndOfTurnUpdates can start before we push.
		setTimeout(async () => {
			debug("dispatching", { command, mode: MODE, sessionId });
			if (MODE !== null) {
				const openSdk = (
					pi as unknown as {
						openSdk?: {
							dispatchExtensionCommand?: (
								sessionManager: object,
								text: string,
							) => Promise<boolean>;
						};
					}
				).openSdk;
				if (openSdk?.dispatchExtensionCommand) {
					try {
						const dispatched = await openSdk.dispatchExtensionCommand(sessionManager, command);
						if (dispatched) {
							debug("dispatched via openSdk.dispatchExtensionCommand", { command });
							return;
						}
					} catch (err) {
						debug("openSdk dispatch failed; falling back", { error: String(err), command });
					}
				}
			}
			switch (MODE) {
				case "tui": {
					const stdin = process.stdin as NodeJS.ReadStream;
					// Native Windows console owns input: stdin.push() is dropped.
					if (process.platform === "win32" && stdin.listenerCount("data") === 0) {
						const injected = (await getWindowsConsoleInput())?.write(command + "\r") ?? false;
						debug("dispatched via Windows console input", { injected, command });
						if (injected) break;
					}
					stdin.push(command + "\r");
					break;
				}
				case "acp":
					if (!sessionId) { debug("sessionId unavailable, cannot dispatch ACP"); return; }
					(process.stdin as NodeJS.ReadStream).push(buildAcpLine(sessionId, command));
					break;
				case "rpc":
				case "rpc-ui":
					if (!_rpcInject) { debug("rpcInject not ready — Bun.stdin.stream() not yet called"); return; }
					_rpcInject(enc.encode(buildRpcLine(command)));
					break;
				case null:
					debug("unknown mode — skipping dispatch");
					break;
			}
		}, 0);
	});
}
