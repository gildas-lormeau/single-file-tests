// Level 2 spec: the characters a font draws, recorded when the page is read, reach the save on
// every path.
//
// "Remove unused fonts" keeps a @font-face rule that has a unicode-range only when the page draws a
// character of that range with it. Some characters are in no text of the page: the browser
// generates them, as the ellipsis of text-overflow. They are known from the record made in the
// page (single-file-core, tested there and in single-file-cli). A save asked by the user passed the
// record on. Auto-save and the save of a selected frame passed the list of fonts without it, so the
// decision fell back on the text of the page and the face of the ellipsis was removed.
//
// The fixture has two faces limited to U+2026. One is used by a paragraph too long for its box, the
// other by a paragraph that is never cut: the first must be kept, the second removed, which shows that the
// removal of unused fonts ran. The fonts are data: URIs of a few bytes, what is read is the rule.

import { join } from "node:path";
import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";
import { autoSaveHelpers, MODES, AUTO_SAVE_DELAY, SAVE_TIMEOUT } from "../expect/autosave.mjs";

const RESPONSE_TIMEOUT = 30000;
const FIXTURE = "generated-characters.html";
const FIXTURE_TITLE = "generated-characters-fixture";
const FRAME_FIXTURE = "generated-characters-frame.html";
const FRAME_TEXT = "FRAME_TEXT";
const OUTER_TEXT = "OUTER_TEXT";
const KEPT_FACE = "EllipsisFace";
const REMOVED_FACE = "ControlFace";
const FONT_FACE_FAMILIES = /@font-face\s*\{[^}]*font-family:\s*["']?([A-Za-z]+)/g;

export const name = "recorded-characters";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await session.closeTab(await session.importSettings({}));

	await test("a save keeps the face that draws a generated character", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		await session.dispatch("save-page", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		return facesProblem(content);
	});

	// The frame is marked the way the context menu marks the frame it was opened in.
	await test("the save of a selected frame keeps it too", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FRAME_FIXTURE));
		await session.evaluate(context, "document.querySelector(\"#frame\").contentDocument.documentElement.dataset.requestedFrameId = true");
		await session.dispatch("save-page", { expectResponse: true, responseTimeout: RESPONSE_TIMEOUT });
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		if (!content.includes(FRAME_TEXT) || content.includes(OUTER_TEXT)) {
			return "the saved page is not the frame alone";
		}
		return facesProblem(content);
	});

	await test("an auto-save keeps it too", async () => {
		const { configure, openAutoSavedPage, savedFiles } = autoSaveHelpers({ session, fixtures });
		await configure(MODES.load);
		const page = await openAutoSavedPage("characters", { url: fixtures.url(FIXTURE) });
		const saved = await savedFiles({ [FIXTURE_TITLE]: 1 }, { timeout: AUTO_SAVE_DELAY * 1000 + SAVE_TIMEOUT });
		await session.closeTab(page.context);
		return saved.problem || facesProblem(readSavedPage(join(session.downloadDir, saved.names[0])));
	});

	// the defaults again, auto-save options included
	await session.closeTab(await session.importSettings({}));
}

function facesProblem(content) {
	const families = Array.from(content.matchAll(FONT_FACE_FAMILIES), match => match[1]);
	if (!families.includes(KEPT_FACE)) {
		return "the face that draws the ellipsis was removed";
	}
	return families.includes(REMOVED_FACE) ? "the face that draws nothing was kept: the removal of unused fonts did not run" : undefined;
}
