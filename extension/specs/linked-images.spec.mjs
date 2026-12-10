// Level 2 spec: images blocked and linked to their original address, in a self-extracting file.
//
// With "block images" and "keep the addresses of the blocked images", a saved page loads its images
// from the original site when it is opened. A self-extracting file is a wrapper page with a policy
// of its own, which stays in force once the page is shown: it did not allow remote images, so such a
// file showed none of them (natural width 0 in Chrome and Firefox, 2026-12-10). The policy follows
// the two options since single-file-core 1.28.0, which the extensions must pass to the step that
// writes the archive.
//
// The page and its image are served by one stub, the saved file by another one, on another port:
// the policy lets the images of the origin of the file through in any case. Only a browser can say
// whether the image is displayed, the file itself is compressed.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";
import { waitForDownload, clearDownloads } from "../expect/saved-page.mjs";

// one transparent pixel
const IMAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const PAGE = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>linked images</title></head><body><p>LINKED_IMAGES_MARKER</p><img id=\"image\" src=\"image.png\" width=\"10\" height=\"10\"></body></html>";
const IMAGE_WIDTH = "(() => { const image = document.getElementById(\"image\"); return image && image.complete ? String(image.naturalWidth) : \"loading\"; })()";
const HTML_PROFILE = { compressContent: false, selfExtractingArchive: false, extractDataFromPage: false };
const ARCHIVE_PROFILE = { compressContent: true, selfExtractingArchive: true, extractDataFromPage: true };
const DEFAULT_PROFILE = { blockImages: false, linkBlockedImages: false, ...HTML_PROFILE };
const WAIT_TIMEOUT = 15000;
const POLL_DELAY = 200;

export const name = "linked-images";
export const level = 2;

export async function run({ session, test }) {
	const origin = await startServer((request, response) => request.url.startsWith("/image.png")
		? response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(IMAGE)
		: response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(PAGE));
	const site = { page: "" };
	const viewer = await startServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(site.page));
	const openedTabs = [];
	try {
		await test("a self-extracting file displays its linked images", async () =>
			await getImageWidth(session, origin, viewer, site, openedTabs, { blockImages: true, linkBlockedImages: true, ...ARCHIVE_PROFILE }) == "1" ? undefined : "the linked image is not displayed");

		// the controls: the same page as plain HTML, and a self-extracting file whose images are
		// only blocked, where nothing must be loaded
		await test("a page saved as HTML displays its linked images", async () =>
			await getImageWidth(session, origin, viewer, site, openedTabs, { blockImages: true, linkBlockedImages: true, ...HTML_PROFILE }) == "1" ? undefined : "the linked image is not displayed");

		await test("a self-extracting file with images only blocked displays none", async () =>
			await getImageWidth(session, origin, viewer, site, openedTabs, { blockImages: true, linkBlockedImages: false, ...ARCHIVE_PROFILE }) == "0" ? undefined : "an image is displayed although the images are blocked");
	} finally {
		for (const context of openedTabs) {
			await session.closeTab(context);
		}
		await session.closeTab(await session.importSettings(DEFAULT_PROFILE));
		origin.close();
		viewer.close();
	}
}

async function getImageWidth(session, origin, viewer, site, openedTabs, profile) {
	await session.closeTab(await session.importSettings(profile));
	clearDownloads(session.downloadDir);
	openedTabs.push(await session.openTab(origin.url + "/page.html"));
	await session.dispatch("save-page");
	site.page = readFileSync(await waitForDownload(session.downloadDir));
	const tab = await session.openTab(viewer.url + "/saved.html?" + Date.now());
	openedTabs.push(tab);
	const deadline = Date.now() + WAIT_TIMEOUT;
	let width = await session.evaluate(tab, IMAGE_WIDTH);
	while ((width == "loading" || width === null || width === undefined) && Date.now() < deadline) {
		await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
		width = await session.evaluate(tab, IMAGE_WIDTH);
	}
	return width;
}

function startServer(listener) {
	const server = createServer(listener);
	return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({
		url: "http://127.0.0.1:" + server.address().port,
		close: () => server.close()
	})));
}
