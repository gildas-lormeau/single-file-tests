// Level 2 spec: a stylesheet whose address redirects keeps its font and its image.
//
// The page of the report loaded "https://unpkg.com/98.css", which redirects to
// "/98.css@0.1.21/dist/98.css". The stylesheet names its fonts relative to itself, so they must be
// looked for next to the address the redirect leads to. The extension gave the save the content of
// the stylesheet without that address: the fonts were asked for next to the first address, the
// server answered 404 and the page was saved without them. The command line tool never had the
// problem.
//
// A resource reaches the save in two ways, and each one has to carry the address:
// - the page fetches it (a stylesheet of the same origin);
// - the page is refused and the background fetches it (another origin, without CORS headers).
// The stylesheet of a frame is checked too: the frame fetches it the first way. Removing the
// address from the first way fails the first and the third test, removing it from the second way
// fails the second test. The resources a frame is asked to fetch for the save (its fonts and its
// images) carry the address as well, but nothing in a saved page shows it.
//
// The fixture stylesheet is served through "/redirect" and lives in "moved/" with its font and its
// image, under names that exist nowhere else: resolved against the first address, they are 404s.

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const FIXTURE = "redirected-stylesheet.html";
const FRAME_FIXTURE = "redirected-stylesheet-frame.html";
const SAVED_IMAGE = /background-image:url\(["']?data:image\/png;base64,/;
const SAVED_FONT = /@font-face\{[^}]*src:url\(["']?data:font\/[^}]*\}/;

export const name = "redirected-stylesheet";
export const level = 2;

export async function run({ session, fixtures, test }) {
	await test("a stylesheet fetched by the page", async () => {
		const content = await save(fixtures.url(FIXTURE));
		return imageProblem(content) || (SAVED_FONT.test(content) ? undefined : "the font of the redirected stylesheet is missing");
	});

	// "localhost" and "127.0.0.1" are the same server and two origins. A font of another origin
	// is not loaded by the page without CORS headers, so only the image is expected here.
	await test("a stylesheet of another origin, fetched by the background", async () => {
		const origin = new URL(fixtures.url(FIXTURE));
		origin.hostname = "localhost";
		return imageProblem(await save(fixtures.url(FIXTURE) + "?origin=" + encodeURIComponent(origin.origin)));
	});

	await test("a stylesheet used by a frame", async () => {
		const content = await save(fixtures.url(FRAME_FIXTURE));
		return imageProblem(content) || (SAVED_FONT.test(content) ? undefined : "the font of the redirected stylesheet is missing");
	});

	async function save(url) {
		const context = await session.openTab(url);
		try {
			clearDownloads(session.downloadDir);
			await session.dispatch("save-page");
			return readSavedPage(await waitForDownload(session.downloadDir));
		} finally {
			await session.closeTab(context);
		}
	}
}

function imageProblem(content) {
	return SAVED_IMAGE.test(content) ? undefined : "the image of the redirected stylesheet is missing";
}
