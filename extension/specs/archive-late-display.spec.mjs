// Level 2 spec: an archive that displays its page while the tab goes to the annotation editor.
//
// An archive displays its page with "document.open()", which cancels a navigation of the tab that
// has started. When the editor opens by itself, both happen at about the same time: Firefox dropped
// the editor in 9 openings out of 96 of ordinary archives, and the reader got the page instead. The
// extension now asks for the editor again when the document is replaced.
//
// The page used here rewrites itself as soon as it is asked to unload, which is when the navigation
// to the editor has started, so that the case happens at every opening and not once in ten. It tells
// the server first, which proves that the case was tested.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const AUTO_OPEN_PROFILE = { compressContent: false, autoOpenEditor: true };
const DEFAULT_PROFILE = { compressContent: false, autoOpenEditor: false };
// its own script throws at once, so the only rewriting is the one of the script added below
const FIXTURE_URL = new URL("../fixtures/pages/archive-stray-tag.html", import.meta.url);
const SCRIPT_TAG = "<script>";
const REWRITTEN_PATH = "/rewritten";
const REWRITING_SCRIPT = "<script>addEventListener(\"beforeunload\",()=>{fetch(\"" + REWRITTEN_PATH + "\",{keepalive:true});" +
	"setTimeout(()=>{document.open();document.write(\"<p>displayed\");document.close()})})</script>";
const EDITOR_PAGE = "editor.html";
const EDITOR_READY = "document.title.startsWith(\"[SingleFile] \")";
const READY_TIMEOUT = 10000;
const POLL_DELAY = 200;

export const name = "archive-late-display";
export const level = 2;

export async function run({ session, test }) {
	let rewritings = 0;
	const fixture = readFileSync(FIXTURE_URL);
	const scriptOffset = fixture.indexOf(SCRIPT_TAG);
	const page = Buffer.concat([fixture.subarray(0, scriptOffset), Buffer.from(REWRITING_SCRIPT), fixture.subarray(scriptOffset)]);
	const server = createServer((request, response) => {
		if (request.url == REWRITTEN_PATH) {
			rewritings++;
		}
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	await session.closeTab(await session.importSettings(AUTO_OPEN_PROFILE));
	const openedTabs = [];
	try {
		await test("the editor opens when the archive displays its page at the same time", async () => {
			openedTabs.push(await session.openTab("http://127.0.0.1:" + server.address().port + "/page.html"));
			const editorOpened = await waitFor(async () => {
				const { contexts } = await session.session.send("browsingContext.getTree", { maxDepth: 0 });
				const tab = contexts.find(({ url }) => url.includes(EDITOR_PAGE));
				if (tab && !openedTabs.includes(tab.context)) {
					openedTabs.push(tab.context);
				}
				return tab && await session.evaluate(tab.context, EDITOR_READY);
			});
			if (!editorOpened) {
				return "the annotation editor did not open";
			}
			// without this request the page was left before it could rewrite itself, and nothing was tested
			return rewritings ? undefined : "the page did not rewrite itself";
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
		for (const context of openedTabs.reverse()) {
			await session.closeTab(context);
		}
		server.closeAllConnections();
		await new Promise(resolve => server.close(resolve));
	}
}

// a tab whose page is loading may have no document to evaluate a script in, which is one more way
// of not being ready
async function waitFor(getValue) {
	const deadline = Date.now() + READY_TIMEOUT;
	while (Date.now() < deadline) {
		try {
			const value = await getValue();
			if (value) {
				return value;
			}
		} catch {
			// ignored
		}
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
	}
}
