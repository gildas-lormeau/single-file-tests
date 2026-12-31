// Level 2 spec: the keys of the area selector.
//
// "Save selection" without a selection displays an outline that follows the mouse, and a click saves
// the element under it. Taking a whole article needed the mouse close to its edge (SingleFile issue
// 2113). Tab now moves the outline to the enclosing element and Shift-Tab moves it back, as in the
// annotation editor. The <div> of the fixture has the size of the <section> it holds: it is passed
// over, or a press of the key would change nothing on the screen.

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";
import { sleep } from "../expect/autosave.mjs";

const FIXTURE = "area-selector.html";
const VIEWPORT = { width: 1000, height: 700 };
const TAB = String.fromCharCode(0xE004);
const SHIFT = String.fromCharCode(0xE008);
const SELECTOR_TAGNAME = "single-file-selection-zone";
const POLL_DELAY = 100;
const POLL_TIMEOUT = 10000;
const TEXTS = ["HOVERED_PARAGRAPH", "SIBLING_PARAGRAPH", "ARTICLE_END", "OTHER_ARTICLE"];
const SECTION_TEXTS = TEXTS.slice(0, 2);
const ARTICLE_TEXTS = TEXTS.slice(0, 3);

export const name = "selection-area-keys";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await test("control: a click saves the element under the mouse", () => check([], TEXTS.slice(0, 1)));
	await test("Tab moves the outline to the enclosing element", () => check([press(TAB)], SECTION_TEXTS));
	await test("Tab pressed twice takes the whole article", () => check([press(TAB), press(TAB)], ARTICLE_TEXTS));
	await test("Tab stops before the whole page", () => check(Array(6).fill(press(TAB)), TEXTS));
	await test("Shift-Tab moves the outline back", () => check([press(TAB), press(TAB), press(TAB, SHIFT)], SECTION_TEXTS));
	await test("the outline stays on the article when the mouse moves a little before the click", () => check([press(TAB), press(TAB), move("#hovered", 6)], ARTICLE_TEXTS));
	await test("the outline follows the mouse again on another element", () => check([press(TAB), press(TAB), move("#sibling")], TEXTS.slice(1, 2)));

	async function check(steps, expectedTexts) {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		try {
			await session.setViewport(context, VIEWPORT.width, VIEWPORT.height);
			await session.dispatch("save-selected-content");
			if (!await waitForSelector(context)) {
				return "the area selector was not displayed";
			}
			for (const step of steps) {
				await step(context);
			}
			await perform(context, [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]);
			const content = readSavedPage(await waitForDownload(session.downloadDir));
			const savedTexts = TEXTS.filter(text => content.includes(text));
			return savedTexts.join() == expectedTexts.join() ? undefined : "saved " + savedTexts.join(", ") + " instead of " + expectedTexts.join(", ");
		} finally {
			await session.closeTab(context);
		}
	}

	// the listeners are there a moment after the message is sent, so the mouse moves until the outline shows
	async function waitForSelector(context) {
		for (let elapsed = 0; elapsed < POLL_TIMEOUT; elapsed += POLL_DELAY) {
			await move("#hovered", elapsed % (2 * POLL_DELAY) ? 1 : 0)(context);
			await sleep(POLL_DELAY);
			if (await session.evaluate(context, "Boolean(document.querySelector(" + JSON.stringify(SELECTOR_TAGNAME) + "))")) {
				return true;
			}
		}
		return false;
	}

	function move(selector, offset = 0) {
		return async context => {
			const rect = JSON.parse(await session.evaluate(context, "JSON.stringify(document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect())"));
			await perform(context, [{ type: "pointerMove", x: Math.round(rect.left + rect.width / 2) + offset, y: Math.round(rect.top + rect.height / 2) }]);
		};
	}

	function press(key, modifier) {
		const actions = [{ type: "keyDown", value: key }, { type: "keyUp", value: key }];
		if (modifier) {
			actions.unshift({ type: "keyDown", value: modifier });
			actions.push({ type: "keyUp", value: modifier });
		}
		return context => session.session.send("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions }] });
	}

	function perform(context, actions) {
		return session.session.send("input.performActions", {
			context,
			actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }]
		});
	}
}
