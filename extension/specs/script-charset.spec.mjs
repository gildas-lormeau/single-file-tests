// Level 2 spec: a script that is not UTF-8, kept in the saved page.
//
// A script is saved as a data: URI in a page that is always UTF-8. A script in another encoding (here
// the page is served as Shift_JIS and the script says nothing of its own) kept its bytes, so its
// strings were garbled when the saved page ran it. Since single-file-core 1.28.0 it is converted to
// UTF-8. The encoding is the one the browser gave to the document: the content script reads it and
// marks the scripts with an attribute, which must not stay in the page the user is viewing.
//
// Level 2 because "block scripts" is unchecked through the Import feature of the options page.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";

const TEXT = "日本語";
// "日本語" in Shift_JIS
const SHIFT_JIS_TEXT = Buffer.from([0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA]);
const PAGE = "<html><head><title>script charset</title></head><body><p id=\"text\"></p><script src=\"text.js\"></script></body></html>";
const SCRIPT = Buffer.concat([Buffer.from("document.getElementById(\"text\").textContent = \""), SHIFT_JIS_TEXT, Buffer.from("\";")]);
const LIVE_TEXT = "document.getElementById(\"text\").textContent";
const MARKED_ELEMENTS = "document.querySelectorAll(\"[data-single-file-script-charset]\").length";
const HTML_PROFILE = { compressContent: false, selfExtractingArchive: false, extractDataFromPage: false };

export const name = "script-charset";
export const level = 2;

export async function run({ session, test }) {
	const server = createServer((request, response) => request.url.startsWith("/text.js")
		? response.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end(SCRIPT)
		: response.writeHead(200, { "content-type": "text/html; charset=shift_jis", "cache-control": "no-store" }).end(PAGE));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	let tab;
	try {
		await session.closeTab(await session.importSettings({ blockScripts: false, ...HTML_PROFILE }));
		clearDownloads(session.downloadDir);
		tab = await session.openTab("http://127.0.0.1:" + server.address().port + "/page.html");
		// the control: the browser reads the script as Shift_JIS in the live page
		await test("the live page shows the text of the script", async () =>
			await session.evaluate(tab, LIVE_TEXT) == TEXT ? undefined : "the live page shows: " + await session.evaluate(tab, LIVE_TEXT));
		await session.dispatch("save-page");
		const content = readFileSync(await waitForDownload(session.downloadDir), "utf-8");

		await test("the script is saved in UTF-8", async () => {
			const source = /<script[^>]*src="?data:[^,]*;base64,([A-Za-z0-9+/=]+)/.exec(content);
			if (!source) {
				return "the saved page does not carry the script as a base64 data URI";
			}
			return Buffer.from(source[1], "base64").toString("utf-8").includes(TEXT) ? undefined : "the script does not hold its text in UTF-8";
		});

		await test("the saved page holds no trace of the mark", async () =>
			content.includes("data-single-file-script-charset") ? "the attribute is in the saved page" : undefined);

		await test("the mark does not stay in the live page", async () =>
			await session.evaluate(tab, MARKED_ELEMENTS) === 0 ? undefined : "marked elements left in the live page: " + await session.evaluate(tab, MARKED_ELEMENTS));
	} finally {
		if (tab) {
			await session.closeTab(tab);
		}
		await session.closeTab(await session.importSettings({ blockScripts: true, ...HTML_PROFILE }));
		server.close();
	}
}
