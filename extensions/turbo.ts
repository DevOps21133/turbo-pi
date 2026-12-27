/**
 * Turbo Pi: the name on the tin. Shows "Turbo Pi" in the start header and in the footer, and adds /turbo,
 * which says what the package adds to Pi.
 * TURBO_PI_HEADER=0 keeps Pi's own start header.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { VERSION } from "@earendil-works/pi-coding-agent";

const TURBO = "1.0.0";
const LOGO = ["▀█▀ █ █ █▀█ █▄▄ █▀█   █▀█ █", " █  █▄█ █▀▄ █▄█ █▄█   █▀▀ █"];

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (_event, ctx) => {
		try {
			ctx.ui.setStatus("turbo", "Turbo Pi");
			if (ctx.mode !== "tui") return;
			if (process.env.TURBO_PI_HEADER === "0") return;
			ctx.ui.setHeader((_tui, theme) => ({
				render: () => [
					"",
					...LOGO.map((line) => "  " + theme.fg("accent", line)),
					"  " + theme.fg("muted", `Pi ${VERSION} with a browser and a remote control`) + theme.fg("dim", `  ·  turbo ${TURBO}`),
					"  " + theme.fg("dim", "/turbo what is inside  ·  /remote phone  ·  /hotkeys keys  ·  ask it to open a website"),
					"",
				],
				invalidate() {},
			}));
		} catch {}
	});

	pi.registerCommand("turbo", {
		description: "What Turbo Pi adds to Pi",
		handler: async (_args, ctx) => {
			ctx.ui.notify(
				[
					`Turbo Pi ${TURBO} on Pi ${VERSION}`,
					"Browser: the model can open and use websites with the browser_* tools (Blood browser). Just ask: \"open news.ycombinator.com and tell me the top story\".",
					"Remote: /remote shows a code, the Pi Remote Control app on your phone scans it.",
					"More: https://devops21133.github.io/turbo-pi/",
				].join("\n"),
				"info",
			);
		},
	});
}
