/**
 * /remote - control this Pi session from a phone browser, with voice.
 *
 *   /remote          start and open a public https address, so the phone reaches it from anywhere.
 *                    By default this is a free Cloudflare quick tunnel: the cloudflared program is fetched once
 *                    from Cloudflare's GitHub releases, no account or server needed. The address changes on
 *                    every start. A fixed address through your own relay is set in ~/.pi/agent/remote.json.
 *   /remote lan      local network only, plain http, no public address
 *   /remote tailscale  https through Tailscale serve instead of a public address
 *   /remote stop     stop
 *   /remote status   show the address and code again
 *   /remote hide     hide the code (it also hides by itself when a phone connects)
 *
 * The page shows the live session, sends prompts into it, can abort a run, listens through the phone's
 * speech recognition and reads answers aloud. Access needs the random token that is part of the address.
 * Node built-ins only, no dependencies. PI_REMOTE_AUTOSTART=1 starts it with the session (used for tests).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { qrText } from "./qr.ts";

const PORT = Number(process.env.PI_REMOTE_PORT || 8770);
const TS_HTTPS_PORT = Number(process.env.PI_REMOTE_TS_PORT || 8443);
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const TOKEN_FILE = join(AGENT_DIR, "remote-token");
const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_LOG = 400;
// Optional settings in ~/.pi/agent/remote.json: {"name": "...", "sshHost": "...", "port": 18770, "publicUrl": "https://..."}.
// With sshHost set,
// this PC opens an SSH tunnel to sshHost, which must forward publicUrl to 127.0.0.1:port. Without it /remote opens
// a Cloudflare quick tunnel.
const RELAY = { sshHost: "", port: 18770, publicUrl: "", name: "" }; // name: shown in the app instead of the host name
try {
	Object.assign(RELAY, JSON.parse(readFileSync(join(AGENT_DIR, "remote.json"), "utf8")));
} catch {}
if (process.env.PI_REMOTE_RELAY === "off") RELAY.sshHost = ""; // force the quick tunnel, for tests
const BIN_DIR = join(AGENT_DIR, "remote-bin");
const CF_ASSET: Record<string, string> = {
	"linux-x64": "cloudflared-linux-amd64",
	"linux-arm64": "cloudflared-linux-arm64",
	"linux-arm": "cloudflared-linux-arm",
	"win32-x64": "cloudflared-windows-amd64.exe",
};
const MAX_BAD = 8; // wrong tokens from one address before it is locked out
const LOCK_MS = 15 * 60 * 1000;

type Item = { id: number; kind: "user" | "assistant" | "thinking" | "tool" | "info"; text: string };

function run(cmd: string, args: string[], timeout = 8000): Promise<{ ok: boolean; out: string }> {
	return new Promise((resolve) => {
		execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || "") + String(stderr || "") }));
	});
}

function loadToken(): string {
	try {
		const t = readFileSync(TOKEN_FILE, "utf8").trim();
		if (t.length >= 32) return t;
	} catch {}
	const t = randomBytes(24).toString("hex");
	mkdirSync(dirname(TOKEN_FILE), { recursive: true });
	writeFileSync(TOKEN_FILE, t + "\n", { mode: 0o600 });
	chmodSync(TOKEN_FILE, 0o600);
	return t;
}

function sameToken(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

function partsText(content: unknown, type: string, field: string): string {
	if (typeof content === "string") return type === "text" ? content : "";
	if (!Array.isArray(content)) return "";
	return content
		.filter((p) => p && p.type === type && typeof p[field] === "string")
		.map((p) => p[field])
		.join("\n");
}

export default function (pi: ExtensionAPI) {
	let server: Server | undefined;
	let token = "";
	let urls: string[] = [];
	let tailscaleServing = false;
	let tunnel: ChildProcess | undefined;
	let cloudflare: ChildProcess | undefined;
	let tunnelWanted = false;
	const bad = new Map<string, { n: number; until: number }>();
	let lastCtx: ExtensionContext | undefined;
	let nextId = 1;
	let busy = false;
	const log: Item[] = [];
	const clients = new Set<ServerResponse>();

	// Events go to phones in two ways: a server-sent stream, and short polls (/api/poll), which also pass through
	// tunnels that buffer streams. Polls read from this numbered buffer.
	const recent: Array<{ seq: number; event: string; data: unknown }> = [];
	const waiters = new Set<() => void>();
	let seq = 0;
	let lastPoll = 0;
	// The answer that is being written right now. A phone that joins or reloads in the middle gets it at once
	// instead of waiting for the end of the message.
	let running: Record<string, string> = { thinking: "", assistant: "" };
	const phones = () => clients.size + (Date.now() - lastPoll < 40000 ? 1 : 0);
	const send = (event: string, data: unknown) => {
		recent.push({ seq: ++seq, event, data });
		if (recent.length > 3000) recent.splice(0, 1000);
		const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
		for (const c of clients) c.write(frame);
		for (const w of waiters) w();
	};
	const add = (kind: Item["kind"], text: string) => {
		if (!text) return;
		const item = { id: nextId++, kind, text };
		log.push(item);
		if (log.length > MAX_LOG) log.shift();
		send("item", item);
	};
	const state = () => ({
		busy,
		model: lastCtx?.model ? `${lastCtx.model.provider}/${lastCtx.model.id}` : "",
		thinking: pi.getThinkingLevel?.() ?? "",
		cwd: lastCtx?.cwd ?? "",
		name: process.env.PI_REMOTE_NAME || RELAY.name || hostname(),
	});
	const sendState = () => send("state", state());

	// Conversation mirror: the same events the terminal shows.
	pi.on("message_end", async (event, ctx) => {
		lastCtx = ctx;
		const m: any = event.message;
		if (m?.role === "user") add("user", partsText(m.content, "text", "text"));
		if (m?.role === "assistant") {
			add("thinking", partsText(m.content, "thinking", "thinking"));
			add("assistant", partsText(m.content, "text", "text"));
			if (m.errorMessage) add("info", `Error: ${m.errorMessage}`);
			running = { thinking: "", assistant: "" };
			send("stream_end", {});
		}
	});
	pi.on("message_update", async (event, ctx) => {
		lastCtx = ctx;
		const e: any = event.assistantMessageEvent;
		const kind = e?.type === "text_delta" ? "assistant" : e?.type === "thinking_delta" ? "thinking" : "";
		if (!kind || typeof e.delta !== "string" || !e.delta) return;
		running[kind] += e.delta;
		send("delta", { kind, text: e.delta });
	});
	pi.on("tool_execution_start", async (event, ctx) => {
		lastCtx = ctx;
		let args = "";
		try {
			args = JSON.stringify(event.args);
		} catch {}
		add("tool", `${event.toolName} ${args.length > 300 ? args.slice(0, 300) + "..." : args}`);
	});
	pi.on("tool_execution_end", async (event) => {
		if (event.isError) add("info", `Tool ${event.toolName} failed`);
	});
	pi.on("agent_start", async (_e, ctx) => {
		lastCtx = ctx;
		busy = true;
		sendState();
	});
	pi.on("agent_settled", async (_e, ctx) => {
		lastCtx = ctx;
		busy = false;
		sendState();
	});
	pi.on("model_select", async (_e, ctx) => {
		lastCtx = ctx;
		sendState();
	});

	function readBody(req: IncomingMessage): Promise<any> {
		return new Promise((resolve) => {
			let data = "";
			req.on("data", (c) => {
				data += c;
				if (data.length > 200_000) req.destroy();
			});
			req.on("end", () => {
				try {
					resolve(JSON.parse(data || "{}"));
				} catch {
					resolve({});
				}
			});
			req.on("error", () => resolve({}));
		});
	}

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const url = new URL(req.url || "/", "http://x");
		const json = (code: number, obj: unknown) => {
			res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
			res.end(JSON.stringify(obj));
		};
		if (req.method === "GET" && url.pathname === "/") {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
			return res.end(readFileSync(join(HERE, "page.html")));
		}
		if (req.method === "GET" && url.pathname === "/manifest.json") {
			return json(200, {
				name: "Pi Remote",
				short_name: "Pi Remote",
				display: "standalone",
				start_url: "/",
				background_color: "#111418",
				theme_color: "#111418",
				icons: [
					{ src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
					{ src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
				],
			});
		}
		for (const size of ["192", "512"]) {
			if (req.method === "GET" && url.pathname === `/icon-${size}.png`) {
				res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400" });
				return res.end(readFileSync(join(HERE, `icon-${size}.png`)));
			}
		}
		const who = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?");
		const b = bad.get(who);
		if (b && b.until > Date.now()) return json(429, { error: "too many wrong tokens, locked for 15 minutes" });
		const given = String(req.headers["x-pi-token"] || url.searchParams.get("t") || "");
		if (!sameToken(given, token)) {
			const n = (b?.n ?? 0) + 1;
			bad.set(who, { n: n >= MAX_BAD ? 0 : n, until: n >= MAX_BAD ? Date.now() + LOCK_MS : 0 });
			return json(401, { error: "wrong or missing token" });
		}
		bad.delete(who);

		if (req.method === "GET" && url.pathname === "/api/state") return json(200, state());
		if (req.method === "GET" && url.pathname === "/api/poll") {
			const first = lastPoll === 0 || Date.now() - lastPoll > 40000;
			lastPoll = Date.now();
			if (first) showPanel(false);
			const after = Number(url.searchParams.get("after") ?? -1);
			const oldest = recent.length > 0 ? recent[0].seq : seq + 1;
			// A new phone, or one that fell behind or outlived a restart, gets the whole conversation again.
			if (!Number.isFinite(after) || after < 0 || after > seq || after < oldest - 1) return json(200, { reset: true, items: log, live: running, state: state(), seq });
			if (seq <= after) {
				await new Promise<void>((resolve) => {
					const done = () => {
						clearTimeout(timer);
						waiters.delete(done);
						resolve();
					};
					const timer = setTimeout(done, 20000);
					waiters.add(done);
					req.on("close", done);
				});
				// let a burst of tokens gather into one answer
				if (seq > after) await new Promise((r) => setTimeout(r, 60));
			}
			lastPoll = Date.now();
			// Words that follow each other travel as one piece: less to send, less for the phone to draw.
			const events: Array<{ event: string; data: any }> = [];
			for (const e of recent) {
				if (e.seq <= after) continue;
				const last = events[events.length - 1];
				const d: any = e.data;
				if (e.event === "delta" && last?.event === "delta" && last.data.kind === d.kind) last.data = { kind: d.kind, text: last.data.text + d.text };
				else events.push({ event: e.event, data: e.data });
			}
			return json(200, { events, seq });
		}
		if (req.method === "GET" && url.pathname === "/api/events") {
			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
			res.write(`event: hello\ndata: ${JSON.stringify({ items: log, live: running, state: state() })}\n\n`);
			clients.add(res);
			showPanel(false);
			const ping = setInterval(() => res.write(": ping\n\n"), 20000);
			req.on("close", () => {
				clearInterval(ping);
				clients.delete(res);
			});
			return;
		}
		if (req.method === "POST" && url.pathname === "/api/prompt") {
			const text = String((await readBody(req)).text || "").trim();
			if (!text) return json(400, { error: "empty" });
			try {
				if (lastCtx && !lastCtx.isIdle()) pi.sendUserMessage(text, { deliverAs: "followUp" });
				else pi.sendUserMessage(text);
				return json(200, { ok: true });
			} catch (e) {
				return json(500, { error: String(e) });
			}
		}
		if (req.method === "POST" && url.pathname === "/api/abort") {
			try {
				lastCtx?.abort();
			} catch {}
			return json(200, { ok: true });
		}
		json(404, { error: "not found" });
	}

	async function tailscaleName(): Promise<string | undefined> {
		const r = await run("tailscale", ["status", "--json"]);
		if (!r.ok) return undefined;
		try {
			const name = JSON.parse(r.out)?.Self?.DNSName as string | undefined;
			return name ? name.replace(/\.$/, "") : undefined;
		} catch {
			return undefined;
		}
	}

	/** Path of cloudflared: from PATH, or our own copy, fetched once from Cloudflare's GitHub releases. */
	async function cloudflaredPath(note: (text: string) => void): Promise<string> {
		const exe = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
		if ((await run(exe, ["--version"])).ok) return exe;
		const own = join(BIN_DIR, exe);
		if (existsSync(own)) return own;
		const asset = CF_ASSET[`${process.platform}-${process.arch}`];
		if (!asset) throw new Error("no automatic cloudflared download for this system: install cloudflared (on macOS: brew install cloudflared) and run /remote again");
		note("First use: fetching the tunnel program cloudflared from github.com/cloudflare/cloudflared (about 40 MB, once)...");
		const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`);
		if (!res.ok) throw new Error(`cloudflared download failed (${res.status})`);
		const data = Buffer.from(await res.arrayBuffer());
		// Compare with the checksum GitHub publishes for the release file, when it can be read.
		try {
			const meta: any = await (await fetch("https://api.github.com/repos/cloudflare/cloudflared/releases/latest", { headers: { "User-Agent": "pi-remote" } })).json();
			const want = meta?.assets?.find((a: any) => a.name === asset)?.digest as string | undefined;
			if (want && want !== `sha256:${createHash("sha256").update(data).digest("hex")}`) throw new Error("checksum");
		} catch (e) {
			if (String(e).includes("checksum")) throw new Error("cloudflared download does not match its published checksum");
		}
		mkdirSync(BIN_DIR, { recursive: true });
		writeFileSync(own, data, { mode: 0o755 });
		return own;
	}

	/** Starts a quick tunnel to the local port and returns its https address. */
	async function openCloudflare(note: (text: string) => void): Promise<string> {
		const exe = await cloudflaredPath(note);
		const target = `http://127.0.0.1:${PORT}`;
		// The shell wrapper ends cloudflared when Pi goes away, however Pi was closed.
		const p =
			process.platform === "win32"
				? spawn(exe, ["tunnel", "--no-autoupdate", "--url", target], { stdio: ["ignore", "pipe", "pipe"] })
				: spawn(
						"sh",
						["-c", `"$1" tunnel --no-autoupdate --url "$2" 2>&1 & s=$!; trap 'kill $s 2>/dev/null; exit 0' TERM INT HUP; while kill -0 "$3" 2>/dev/null && kill -0 $s 2>/dev/null; do sleep 2; done; kill $s 2>/dev/null`, "pi-remote-tunnel", exe, target, String(process.pid)],
						{ stdio: ["ignore", "pipe", "pipe"] },
					);
		cloudflare = p;
		p.on("error", () => {});
		return await new Promise<string>((resolve, reject) => {
			let text = "";
			const timer = setTimeout(() => reject(new Error("the tunnel did not come up within 40 seconds")), 40000);
			const onData = (chunk: Buffer) => {
				text += chunk.toString();
				const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
				if (m) {
					clearTimeout(timer);
					resolve(m[0]);
				}
				if (text.length > 100000) text = text.slice(-20000);
			};
			p.stdout?.on("data", onData);
			p.stderr?.on("data", onData);
			p.on("exit", () => {
				clearTimeout(timer);
				if (cloudflare === p) cloudflare = undefined;
				reject(new Error("the tunnel program stopped"));
			});
		});
	}

	// SSH tunnel to the relay host; restarted while remote control is on. A small shell wrapper ends ssh when Pi
	// goes away, however Pi was closed.
	function openTunnel() {
		if (!RELAY.sshHost || tunnel || !tunnelWanted) return;
		const ssh = `ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -R 127.0.0.1:${RELAY.port}:127.0.0.1:${PORT} "$1"`;
		const script = `${ssh} & s=$!; trap 'kill $s 2>/dev/null; exit 0' TERM INT HUP; while kill -0 "$2" 2>/dev/null && kill -0 $s 2>/dev/null; do sleep 2; done; kill $s 2>/dev/null`;
		const p = spawn("sh", ["-c", script, "pi-remote-tunnel", RELAY.sshHost, String(process.pid)], { stdio: "ignore" });
		tunnel = p;
		p.on("exit", () => {
			if (tunnel === p) tunnel = undefined;
			if (tunnelWanted) setTimeout(openTunnel, 5000);
		});
		p.on("error", () => {});
	}

	async function start(mode: string, ctx: ExtensionContext): Promise<string> {
		lastCtx = ctx;
		if (server) return status();
		token = loadToken();
		const host = mode === "lan" ? "0.0.0.0" : "127.0.0.1";
		const s = createServer((req, res) => {
			handle(req, res).catch(() => {
				try {
					res.writeHead(500).end();
				} catch {}
			});
		});
		await new Promise<void>((resolve, reject) => {
			s.once("error", reject);
			s.listen(PORT, host, () => resolve());
		});
		server = s;
		// d = a stable id of this computer, so the app updates its saved connection when the address changes
		const query = `/?t=${token}&d=${createHash("sha256").update(token).digest("hex").slice(0, 12)}`;
		urls = [`http://127.0.0.1:${PORT}${query}`];
		if (RELAY.sshHost) {
			tunnelWanted = true;
			openTunnel();
			urls.unshift(`${RELAY.publicUrl}${query}`);
		} else if (mode !== "lan" && mode !== "tailscale") {
			try {
				urls.unshift(`${await openCloudflare((text) => ctx.ui.notify(text, "info"))}${query}`);
			} catch (e) {
				urls.push(`(no public address: ${e instanceof Error ? e.message : e})`);
			}
		}
		if (mode === "lan") {
			for (const list of Object.values(networkInterfaces())) {
				for (const a of list || []) if (a.family === "IPv4" && !a.internal) urls.push(`http://${a.address}:${PORT}${query}`);
			}
		}
		const name = mode === "tailscale" ? await tailscaleName() : undefined;
		if (name) {
			const r = await run("tailscale", ["serve", "--bg", `--https=${TS_HTTPS_PORT}`, `http://127.0.0.1:${PORT}`], 15000);
			if (r.ok) {
				tailscaleServing = true;
				urls.unshift(`https://${name}:${TS_HTTPS_PORT}${query}`);
			} else {
				urls.push(`(tailscale serve failed: ${r.out.trim().split("\n")[0]})`);
			}
		}
		return status();
	}

	async function stop(): Promise<void> {
		for (const c of clients) c.end();
		clients.clear();
		for (const w of waiters) w();
		lastPoll = 0;
		tunnelWanted = false;
		tunnel?.kill();
		tunnel = undefined;
		cloudflare?.kill();
		cloudflare = undefined;
		if (tailscaleServing) {
			await run("tailscale", ["serve", `--https=${TS_HTTPS_PORT}`, "off"]);
			tailscaleServing = false;
		}
		await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
		server = undefined;
		urls = [];
	}

	function status(): string {
		if (!server) return "Remote control is off. Start it with /remote";
		return `Remote control is on. ${phones()} phone(s) connected.`;
	}

	// The pairing code and address, shown above the editor until a phone connects.
	function showPanel(show: boolean) {
		const ui = lastCtx?.ui;
		if (!ui) return;
		try {
			if (!server) {
				ui.setWidget("remote", undefined);
				ui.setStatus("remote", undefined);
				return;
			}
			ui.setStatus("remote", phones() > 0 ? "remote: phone connected" : "remote: on");
			if (!show) return ui.setWidget("remote", undefined);
			const hint = urls[0].startsWith("https://") ? "Scan with the Pi Remote Control app, or open the address in a phone browser." : "No https address: voice in a phone browser needs one.";
			const lines = [...qrText(urls[0]).split("\n"), "", ...urls, hint, "/remote hide removes this, /remote stop ends remote control."];
			// A component instead of a string list: string-list widgets are cut after 10 lines.
			ui.setWidget("remote", () => ({ render: () => lines.map((l) => " " + l), invalidate() {} }));
		} catch {}
	}

	// Never leave the tunnel behind when Pi is closed or killed.
	process.once("exit", () => {
		tunnel?.kill();
		cloudflare?.kill();
	});

	pi.registerCommand("remote", {
		description: "Control this session from your phone, with voice (/remote, /remote stop, /remote hide)",
		getArgumentCompletions: (prefix: string) => {
			const items = ["stop", "hide", "status", "lan", "tailscale"].filter((v) => v.startsWith(prefix.trim().toLowerCase())).map((v) => ({ value: v, label: v }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const arg = (args || "").trim().toLowerCase().split(/\s+/)[0];
			try {
				lastCtx = ctx;
				if (arg === "stop" || arg === "off") {
					await stop();
					showPanel(false);
					ctx.ui.notify("Remote control stopped.", "info");
				} else if (arg === "hide") {
					showPanel(false);
				} else if (arg === "status") {
					ctx.ui.notify(status(), "info");
					showPanel(true);
				} else {
					ctx.ui.notify(await start(arg, ctx), "info");
					showPanel(true);
				}
			} catch (e) {
				ctx.ui.notify(`Remote control failed: ${e}`, "error");
			}
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		lastCtx = ctx;
		if (process.env.PI_REMOTE_AUTOSTART === "1" && !server) {
			try {
				await start(process.env.PI_REMOTE_MODE || "", ctx);
			} catch {}
		}
		if (server) sendState();
	});
	pi.on("session_shutdown", async (event) => {
		// Keep serving across /new, /resume, /reload and forks; stop only when Pi quits.
		if (event.reason === "quit") await stop();
	});
}
