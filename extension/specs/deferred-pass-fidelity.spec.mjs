// Level 3 spec: what the deferred content pass leaves in the saved page and in the live one, and
// how grouped duplicate images are written (measured in Chrome 158 and Firefox 161, 2026-12-10).
//
// - The pass marked any element whose "src" attribute changed, not only images: a <div> or a custom
//   element was saved with data-single-file-lazy-loaded-src="undefined".
// - While it runs, the pass replaces Element.prototype.getBoundingClientRect. A page keeping a
//   reference to the replacement got a TypeError from it once the pass had ended.
// - With "keep the zoom level", the inline transform and min-height the page gave to its root
//   element were kept in "-sf-*" properties, which browsers do not store: they were lost in the
//   saved page, and in the live page once the save was over.
// - A grouped duplicate image was drawn as a background of its element: it was not printed with
//   the default settings and lost its own background colour in its padding. It is now given as
//   the content of the element.
//
// The live page is read with session.evaluate, which is why the spec is at level 3. What the saved
// markup looks like is tested in single-file-core (zoom-level-reset.js, grouped-image-markup.js),
// and the rects in single-file-cli (deferred-pass-fidelity.test.js).

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const FIXTURE = "deferred-pass.html";
const LIVE_STATE = "JSON.stringify({ style: document.documentElement.getAttribute(\"style\"), kept: document.body.dataset.kept, inner: String(innerHeight) == document.body.dataset.inner })";

// the variables of the grouped images start with "--sf-" as well
const BACKUP_PROPERTIES = /--sf-(zoom|transform|min-height)/;

export const name = "deferred-pass-fidelity";
export const level = 3;

export async function run({ session, fixtures, test }) {
	let content = "";
	let liveState = {};

	await test("the fixture is saved", async () => {
		({ content, liveState } = await save());
		return content.includes("id=marked") || content.includes("id=\"marked\"") ? undefined : "the saved page has no content";
	});

	await test("only images are marked when their src changes during the pass", async () =>
		content.includes("lazy-loaded-src") ? "an element is saved with the marker of the pass" : undefined);

	await test("a kept reference to the replaced getBoundingClientRect works after the pass", async () =>
		liveState.kept == "works" ? undefined : "the kept function: " + liveState.kept);

	await test("the root element keeps its inline styles in the saved page", async () => rootStyleError(savedRootStyle(content)));

	await test("the live page gets its inline styles and its window size back", async () =>
		rootStyleError(liveState.style || "") || (liveState.inner ? undefined : "innerHeight is not the one of the window"));

	await test("grouped images are the content of their elements, not backgrounds", async () =>
		(content.split("content:var(--sf-img-").length - 1 == 3 ? undefined : "the three images are not grouped: " + content.split("content:var(--sf-img-").length)
		|| (content.includes("background-image:var(") ? "a grouped image is drawn as a background" : undefined));

	await test("with the zoom level kept, the saved page keeps the inline styles of the root element", async () => {
		await session.closeTab(await session.importSettings({ loadDeferredContentKeepZoomLevel: true }));
		({ content, liveState } = await save());
		return rootStyleError(savedRootStyle(content))
			|| (content.includes("scale3d") ? "the page is saved zoomed out" : undefined)
			|| (BACKUP_PROPERTIES.test(content) ? "the backups are saved" : undefined);
	});

	await test("with the zoom level kept, the live page gets its inline styles back", async () => {
		const error = rootStyleError(liveState.style || "")
			|| ((liveState.style || "").includes("scale3d") ? "the live page stays zoomed out" : undefined)
			|| (BACKUP_PROPERTIES.test(liveState.style || "") ? "the backups stay in the live page" : undefined)
			|| (liveState.inner ? undefined : "innerHeight is not the one of the window");
		await session.closeTab(await session.importSettings({ loadDeferredContentKeepZoomLevel: false }));
		return error;
	});

	async function save() {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		await session.dispatch("save-page");
		const content = readSavedPage(await waitForDownload(session.downloadDir));
		const liveState = JSON.parse(await session.evaluate(context, LIVE_STATE));
		await session.closeTab(context);
		return { content, liveState };
	}
}

function savedRootStyle(content) {
	const match = content.match(/<html[^>]*?style="?([^">]*)/);
	return match ? match[1] : "";
}

function rootStyleError(style) {
	return (/transform:\s*rotate\(2deg\)/.test(style) ? undefined : "the transform is missing: " + style)
		|| (/min-height:\s*5px/.test(style) ? undefined : "the min-height is missing: " + style);
}
