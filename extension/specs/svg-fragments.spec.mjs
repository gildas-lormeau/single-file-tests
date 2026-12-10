// Level 2 spec: SVG fragments, in what only a browser and an extension show.
//
// Two <img> of one SVG file with different fragments: Chrome reports the address of the first
// image that loaded the file as the currentSrc of the other, so both were saved with the first
// fragment. The file has a :target rule, which makes the fragment decide what is drawn.
//
// An SVG file referenced by <use>: the symbol comes with the rules of the file, limited to it, the
// gradient it uses and its image. The image is only known once the file is fetched, after the other
// requests of the page have started, and an extension fetches it through its own path. A symbol
// holding no gradient is used in two <svg> and inlined once.
//
// What the saved markup looks like for each case is tested in single-file-core
// (svg-sprite-fragments.js, svg-use-external.js).

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const FIXTURE = "svg-fragments.html";

export const name = "svg-fragments";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let content = "";

	await test("the fixture is saved", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		await session.dispatch("save-page");
		content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		return content.includes("<svg id=icon") || content.includes("<svg id=\"icon\"") ? undefined : "the saved page has no icon";
	});

	await test("each image of one file keeps its own fragment", async () => {
		const first = getElement("img", "first");
		const second = getElement("img", "second");
		return (/src="?data:image\/svg\+xml;base64,[^"#> ]+#first/.test(first) ? undefined : "the first image lost its fragment: " + shorten(first))
			|| (/src="?data:image\/svg\+xml;base64,[^"#> ]+#second/.test(second) ? undefined : "the second image has another fragment: " + shorten(second));
	});

	await test("a file referenced by <use> comes with its rules, its gradient and its image", async () => {
		const svg = getSVG("icon");
		const id = (svg.match(/<symbol id="?(sf-svg-\d+)/) || [])[1];
		if (!id) {
			return "the symbol was not inlined: " + shorten(svg);
		}
		return (svg.includes("#" + id + ":is(.tint),#" + id + " :is(.tint){fill:red}") ? undefined : "the rule of the file is missing: " + shorten(svg))
			|| (new RegExp("<lineargradient id=\"?" + id + "-shade").test(svg) && svg.includes("url(#" + id + "-shade)") ? undefined : "the gradient is missing: " + shorten(svg))
			|| (/<image href="?data:image\/png;base64,/.test(svg) ? undefined : "the image of the file was not fetched: " + shorten(svg))
			|| (new RegExp("<use href=\"?#" + id + "[\"> ]").test(svg) ? undefined : "the <use> does not reference the symbol: " + shorten(svg));
	});

	await test("a symbol holding no gradient is inlined once for two <svg>", async () => {
		const id = (getSVG("plain-a").match(/<symbol id="?(sf-svg-\d+)/) || [])[1];
		const second = getSVG("plain-b");
		if (!id) {
			return "the symbol was not inlined: " + shorten(getSVG("plain-a"));
		}
		return (second.includes("<symbol") ? "the symbol was inlined twice: " + shorten(second) : undefined)
			|| (new RegExp("<use href=\"?#" + id + "[\"> ]").test(second) ? undefined : "the second <use> does not reference the shared symbol: " + shorten(second));
	});

	function getElement(tagName, id) {
		return (content.match(new RegExp("<" + tagName + " id=\"?" + id + "[\" ][^>]*>")) || [""])[0];
	}

	function getSVG(id) {
		const start = content.search(new RegExp("<svg id=\"?" + id + "[\" ]"));
		return start == -1 ? "" : content.substring(start, content.indexOf("</svg>", start) + 6);
	}

	function shorten(text) {
		return text.replace(/base64,[A-Za-z0-9+/=]{40,}/g, "base64,...").substring(0, 600);
	}
}
