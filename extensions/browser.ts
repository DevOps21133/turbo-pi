/**
 * A web browser for the model: the Blood browser, as Pi tools.
 *
 * The package carries the browser as one program (bin/bb-linux-x64, Linux on x86-64). This extension starts it
 * once per Pi session, in its "mcp" mode, and passes each tool call on to it over its standard input and output.
 * The tools are the browser's own (open, snapshot, click, type, press, select, scroll, back, read, tabs, tab,
 * settings, screenshot) with "browser_" in front, because Pi already has a tool called read.
 *
 * TURBO_PI_BROWSER=/path/to/bb uses another copy of the browser, for example one you built yourself.
 * Node built-ins only, no dependencies.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED = process.platform === "linux" && process.arch === "x64" ? join(HERE, "..", "bin", "bb-linux-x64") : "";
const BB = process.env.TURBO_PI_BROWSER || BUNDLED;
const HELLO = { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "turbo-pi", version: "1.0.1" } };

type Tool = { name: string; description: string; inputSchema: any };
type Result = { content?: Array<{ type: string; text?: string }>; isError?: boolean };

/** The browser's own list of tools, asked once when Pi starts. */
function listTools(): Tool[] {
	if (!BB || !existsSync(BB)) return [];
	const input = [
		{ jsonrpc: "2.0", id: 1, method: "initialize", params: HELLO },
		{ jsonrpc: "2.0", id: 2, method: "tools/list" },
	]
		.map((m) => JSON.stringify(m))
		.join("\n");
	const run = spawnSync(BB, ["mcp"], { input: input + "\n", encoding: "utf8", timeout: 15000 });
	for (const line of String(run.stdout || "").split("\n")) {
		try {
			const tools = JSON.parse(line)?.result?.tools;
			if (Array.isArray(tools)) return tools;
		} catch {}
	}
	return [];
}

export default function (pi: ExtensionAPI) {
	let child: ChildProcessWithoutNullStreams | undefined;
	let nextId = 1;
	const waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();

	function send(message: unknown) {
		child?.stdin.write(JSON.stringify(message) + "\n");
	}

	function request(method: string, params: unknown): Promise<any> {
		return new Promise((resolve, reject) => {
			const id = nextId++;
			waiting.set(id, { resolve, reject });
			send({ jsonrpc: "2.0", id, method, params });
		});
	}

	/** The one browser of this Pi session; started on the first call, and again if it ever stops. */
	async function browser(): Promise<void> {
		if (child) return;
		const c = spawn(BB, ["mcp"], { stdio: ["pipe", "pipe", "pipe"] });
		child = c;
		let buffer = "";
		c.stdout.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				try {
					const m = JSON.parse(line);
					const w = waiting.get(m.id);
					if (!w) continue;
					waiting.delete(m.id);
					if (m.error) w.reject(new Error(String(m.error.message || "the browser refused the call")));
					else w.resolve(m.result);
				} catch {}
			}
		});
		c.stderr.on("data", () => {});
		c.stdin.on("error", () => {});
		const gone = () => {
			if (child === c) child = undefined;
			for (const w of waiting.values()) w.reject(new Error("the browser stopped; call the tool again to start it anew"));
			waiting.clear();
		};
		c.on("exit", gone);
		c.on("error", gone);
		await request("initialize", HELLO);
		send({ jsonrpc: "2.0", method: "notifications/initialized" });
	}

	const stop = () => {
		try {
			child?.kill();
		} catch {}
		child = undefined;
	};
	process.once("exit", stop);
	pi.on("session_shutdown", async (event) => {
		if (event.reason === "quit") stop();
	});

	const tools = listTools();
	for (const tool of tools) {
		const first = tool.name === "open";
		pi.registerTool({
			name: `browser_${tool.name}`,
			label: `Browser ${tool.name}`,
			description: tool.description,
			...(first
				? {
						promptSnippet: "Open a web page in the built-in browser and get its text with numbered links, buttons and fields",
						promptGuidelines: [
							"To look something up on the web or to use a website, call browser_open with the address. The other browser_ tools (browser_click, browser_type, browser_read and so on) act on the page it returned, using the numbers in [brackets]. Where a browser result names a tool without the prefix (snapshot, read), it means the browser_ tool of that name.",
						],
					}
				: {}),
			parameters: tool.inputSchema && tool.inputSchema.type === "object" ? tool.inputSchema : { type: "object", properties: {} },
			async execute(_toolCallId: string, params: unknown, signal?: AbortSignal) {
				await browser();
				const call = request("tools/call", { name: tool.name, arguments: params ?? {} }) as Promise<Result>;
				const result = await (signal
					? Promise.race([
							call,
							new Promise<Result>((_resolve, reject) => {
								if (signal.aborted) reject(new Error("stopped"));
								signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
							}),
						])
					: call);
				const text = (result.content || [])
					.filter((c) => c.type === "text" && typeof c.text === "string")
					.map((c) => c.text)
					.join("\n");
				return {
					content: [{ type: "text" as const, text: text || (result.isError ? "the browser reported an error" : "done") }],
					details: { tool: tool.name },
					...(result.isError ? { isError: true } : {}),
				};
			},
		});
	}

	pi.registerCommand("browser", {
		description: "Is the built-in browser ready?",
		handler: async (_args, ctx) => {
			if (tools.length > 0) {
				return ctx.ui.notify(
					[
						`Browser ready: ${tools.length} tools (${tools.map((t) => "browser_" + t.name).join(", ")}).`,
						`When a page action stops with APPROVAL NEEDED (signing in, paying, sending, deleting), you decide, in another terminal: ${BB} pending, then ${BB} approve or ${BB} deny.`,
					].join("\n"),
					"info",
				);
			}
			if (!BB) return ctx.ui.notify("The bundled browser runs on Linux (x86-64) only. Set TURBO_PI_BROWSER to your own copy of the Blood browser to use it here.", "warning");
			ctx.ui.notify(`The browser did not start: ${BB}`, "error");
		},
	});
}
