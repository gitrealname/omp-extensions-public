import type { Config } from "./config";

export interface CallResult {
	ok: boolean;
	data?: unknown;
	error?: string;
}

export interface CallOptions {
	timeoutMs?: number;
}

export interface AiMemoryClient {
	call(tool: string, args: Record<string, unknown>, cwd: string, options?: CallOptions): Promise<CallResult>;
}

function parseJson(text: string): unknown {
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	try {
		return JSON.parse(trimmed);
	} catch {
		return trimmed;
	}
}

export class CliClient implements AiMemoryClient {
	constructor(private readonly cfg: Config) {}

	async call(
		tool: string,
		args: Record<string, unknown>,
		cwd: string,
		options: CallOptions = {},
	): Promise<CallResult> {
		const cmd = [this.cfg.command];
		if (this.cfg.dataDir) cmd.push("--data-dir", this.cfg.dataDir);
		cmd.push("call", tool, JSON.stringify(args));
		try {
			const proc = Bun.spawn(cmd, {
				cwd,
				stdout: "pipe",
				stderr: "pipe",
				signal: AbortSignal.timeout(options.timeoutMs ?? this.cfg.timeoutMs),
				env: Bun.env,
			});
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (exitCode !== 0) {
				const detail = (stderr || stdout).trim().split("\n").slice(-3).join(" | ");
				return { ok: false, error: `exit ${exitCode}: ${detail}` };
			}
			return { ok: true, data: parseJson(stdout) };
		} catch (error) {
			return { ok: false, error: String(error) };
		}
	}
}