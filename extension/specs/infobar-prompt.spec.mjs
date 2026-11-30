// Level 2 spec: the dialog of the option "open a prompt dialog to edit the infobar content".
//
// The dialog replaced the native prompt(), whose single line validates on Enter (#1504). It is a
// <dialog> opened with showModal() in a closed shadow root, so nothing of it can be reached by a
// script: the spec drives it with the real keyboard and the real pointer, and reads the result in
// the saved file, where the infobar content is written in the header comment after "info:".
//
// What can go wrong, one test each:
// - Enter must add a line and Ctrl+Enter must validate;
// - the keys typed in the dialog must not reach the listeners of the page: its host is all a page
//   sees as the target of the event, so a page with keyboard shortcuts would run them at each
//   letter;
// - Escape cancels the dialog and not the save. The extension listens to Escape on the window to
//   cancel a save, ahead of the dialog: left active, it keeps the key for itself and the save is
//   cancelled, which the test sees as a download that never comes;
// - a click outside the field moves the focus to the dialog element, in both browsers, and the next
//   key would be lost;
// - the "\n" of the template must be a real line in the field. The saved file cannot tell, the
//   capture converts what is left of them, so the test moves the caret one line up before typing.
//
// The profile delays the end of the capture by one second, so that a cancellation sent by the Escape
// key has the time to reach the background before the file is written.

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const ENTER = String.fromCharCode(0xE007);
const ESCAPE = String.fromCharCode(0xE00C);
const ARROW_UP = String.fromCharCode(0xE013);
const CONTROL = String.fromCharCode(0xE009);
const PROMPT_TAGNAME = "singlefile-prompt";
const PROMPT_TIMEOUT = 30000;
const PROMPT_POLL_DELAY = 100;
const VIEWPORT = { width: 1000, height: 700 };
const OUTSIDE_POINT = { x: 5, y: 5 };
// the template is written as a user types it: the two characters "\" and "n" stand for a new line
const PROMPT_PROFILE = { confirmInfobarContent: true, infobarTemplate: "FIRST\\nSECOND", delayAfterProcessing: 1 };
const DEFAULT_PROFILE = { confirmInfobarContent: false, infobarTemplate: "", delayAfterProcessing: 0 };
const PAGE_KEYS_SCRIPT = "document.addEventListener('keydown', () => document.documentElement.dataset.pageKeys = Number(document.documentElement.dataset.pageKeys || 0) + 1)";
// the shortcut that cancels a save prevents the default action of the keyup it acts on
const ESCAPE_SCRIPT = "addEventListener('keyup', event => { if (event.key == 'Escape') { document.documentElement.dataset.escapeUsed = event.defaultPrevented; } }, true)";

export const name = "infobar-prompt";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await session.closeTab(await session.importSettings(PROMPT_PROFILE));
	try {
		await test("Enter adds a line to the infobar content and Ctrl+Enter validates it", async () => {
			const { content, pageKeys } = await save(session, fixtures, async context => {
				await session.pressKey(context, ENTER);
				await session.pressKey(context, "t");
				await session.pressKey(context, "h");
				await validate(session, context);
			});
			if (!content.includes("info: FIRST\nSECOND\nth\n")) {
				return "the header comment does not hold the three lines: " + JSON.stringify(readInfo(content));
			}
			// the control: the listener of the page does count keys, or a zero would prove nothing
			if (pageKeys.outside != 1) {
				return "the page did not count the key typed before the dialog: " + pageKeys.outside;
			}
			return pageKeys.inside == pageKeys.outside ? undefined : "the page received " + (pageKeys.inside - pageKeys.outside) + " of the keys typed in the dialog";
		});

		await test("Escape cancels the dialog and the page is still saved", async () => {
			const { content, escapeUsed } = await save(session, fixtures, async context => {
				await session.pressKey(context, "x");
				await session.pressKey(context, ESCAPE);
			});
			if (escapeUsed) {
				return "the release of the Escape key was used by the shortcut that cancels the save";
			}
			return content.includes("info:") ? "the cancelled content was written: " + JSON.stringify(readInfo(content)) : undefined;
		});

		await test("a key typed after a click outside the field still goes to the field", async () => {
			const { content } = await save(session, fixtures, async context => {
				await session.session.send("input.performActions", {
					context,
					actions: [{
						type: "pointer",
						id: "mouse",
						parameters: { pointerType: "mouse" },
						actions: [
							{ type: "pointerMove", x: OUTSIDE_POINT.x, y: OUTSIDE_POINT.y },
							{ type: "pointerDown", button: 0 },
							{ type: "pointerUp", button: 0 }
						]
					}]
				});
				await session.pressKey(context, "z");
				await validate(session, context);
			});
			return content.includes("info: FIRST\nSECONDz\n") ? undefined : "the key was lost: " + JSON.stringify(readInfo(content));
		});

		await test("a line break of the template is a line in the field", async () => {
			const { content } = await save(session, fixtures, async context => {
				await session.pressKey(context, ARROW_UP);
				await session.pressKey(context, "q");
				await validate(session, context);
			});
			return content.includes("info: FIRSTq\nSECOND\n") ? undefined : "the key did not land at the end of the first line: " + JSON.stringify(readInfo(content));
		});
	} finally {
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
	}
}

async function save(session, fixtures, typeInDialog) {
	const context = await session.openTab(fixtures.url("simple.html"));
	try {
		await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
		await session.activate(context);
		await session.evaluate(context, PAGE_KEYS_SCRIPT);
		await session.evaluate(context, ESCAPE_SCRIPT);
		await session.pressKey(context, "a");
		const outside = await readPageKeys(session, context);
		clearDownloads(session.downloadDir);
		await session.dispatch("save-page");
		await waitForPrompt(session, context);
		await typeInDialog(context);
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		const escapeUsed = await session.evaluate(context, "document.documentElement.dataset.escapeUsed == 'true'");
		return { content, escapeUsed, pageKeys: { outside, inside: await readPageKeys(session, context) } };
	} finally {
		await session.closeTab(context);
	}
}

async function validate(session, context) {
	await session.session.send("input.performActions", {
		context,
		actions: [{
			type: "key",
			id: "keyboard",
			actions: [
				{ type: "keyDown", value: CONTROL },
				{ type: "keyDown", value: ENTER },
				{ type: "keyUp", value: ENTER },
				{ type: "keyUp", value: CONTROL }
			]
		}]
	});
}

async function waitForPrompt(session, context) {
	const deadline = Date.now() + PROMPT_TIMEOUT;
	while (Date.now() < deadline) {
		if (await session.evaluate(context, "Boolean(document.querySelector(" + JSON.stringify(PROMPT_TAGNAME) + "))")) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, PROMPT_POLL_DELAY));
	}
	throw new Error("the dialog did not open within " + PROMPT_TIMEOUT + "ms");
}

async function readPageKeys(session, context) {
	return Number(await session.evaluate(context, "document.documentElement.dataset.pageKeys || 0"));
}

function readInfo(content) {
	const start = content.indexOf("info:");
	return start == -1 ? null : content.slice(start, content.indexOf("-->", start));
}
