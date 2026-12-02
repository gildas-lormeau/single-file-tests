// Level 2 spec: the bar of the option "embed image > custom image" (SingleFile#2090).
//
// With this option a save waits for the user: a bar at the top of the page holds the button
// "Open image..." and a cross. The capture has already put its mask over the page at that
// moment, and the mask is shown in the top layer since 1.28.0. The bar was not, so it was drawn
// under the mask whatever its z-index: the button and the cross could be seen and not clicked,
// and the save never ended. The bar and the mask sit in shadow roots, so the spec does not look
// at the styles: it clicks with the real pointer and reads what the click did.
//
// - the button must open the file picker, which the browser reports with an event;
// - the cross must let the save go on without an image, which the test sees as a download.

import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";

const BAR_TAGNAME = "singlefile-open-file-bar";
const BAR_TIMEOUT = 30000;
const FILE_DIALOG_TIMEOUT = 10000;
const POLL_DELAY = 100;
const VIEWPORT = { width: 1000, height: 700 };
const FILE_DIALOG_EVENT = "input.fileDialogOpened";
const EMBEDDED_IMAGE_PROFILE = { compressContent: true, selfExtractingArchive: true, insertEmbeddedImage: true, insertEmbeddedScreenshotImage: false };
const DEFAULT_PROFILE = { compressContent: false, selfExtractingArchive: true, insertEmbeddedImage: false, insertEmbeddedScreenshotImage: false };

export const name = "embedded-image";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let fileDialogs = 0;
	session.session.on(FILE_DIALOG_EVENT, () => fileDialogs++);
	await session.session.subscribe([FILE_DIALOG_EVENT]);
	await session.closeTab(await session.importSettings(EMBEDDED_IMAGE_PROFILE));
	try {
		await test("a click on the button of the bar opens the file picker", async () => {
			const context = await startSave(session, fixtures);
			try {
				// the import of the settings opens a file picker too, only the ones opened from now on count
				fileDialogs = 0;
				await click(session, context, await getCenter(session, context, "button"));
				const deadline = Date.now() + FILE_DIALOG_TIMEOUT;
				while (!fileDialogs && Date.now() < deadline) {
					await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
				}
				return fileDialogs ? undefined : "no file picker was opened within " + FILE_DIALOG_TIMEOUT + "ms";
			} finally {
				await session.closeTab(context);
			}
		});

		await test("a click on the cross of the bar saves the page without an image", async () => {
			const context = await startSave(session, fixtures);
			try {
				await click(session, context, await getCenter(session, context, ".close-button"));
				await waitForDownload(session.downloadDir);
			} finally {
				await session.closeTab(context);
			}
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
	}
}

async function startSave(session, fixtures) {
	const context = await session.openTab(fixtures.url("simple.html"));
	await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
	await session.activate(context);
	clearDownloads(session.downloadDir);
	await session.dispatch("save-page");
	const deadline = Date.now() + BAR_TIMEOUT;
	while (Date.now() < deadline) {
		if (await session.evaluate(context, "Boolean(document.querySelector(" + JSON.stringify(BAR_TAGNAME) + "))")) {
			return context;
		}
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
	}
	await session.closeTab(context);
	throw new Error("the bar was not displayed within " + BAR_TIMEOUT + "ms");
}

// the shadow root of the bar is open, the page can measure what it holds
async function getCenter(session, context, selector) {
	return JSON.parse(await session.evaluate(context, `(() => {
		const rect = document.querySelector(${JSON.stringify(BAR_TAGNAME)}).shadowRoot.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
		return JSON.stringify({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
	})()`));
}

async function click(session, context, { x, y }) {
	await session.session.send("input.performActions", {
		context,
		actions: [{
			type: "pointer",
			id: "mouse",
			parameters: { pointerType: "mouse" },
			actions: [
				{ type: "pointerMove", x, y },
				{ type: "pointerDown", button: 0 },
				{ type: "pointerUp", button: 0 }
			]
		}]
	});
}
