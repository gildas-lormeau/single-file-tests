// Level 3 spec: a profile that turns on 'pass "Referer" header on cross-origin errors' on a
// browser where the optional "webRequest" permission was never granted.
//
// The options page asks for the permission when the option is ticked, and the Import feature
// switches the option off, so neither leaves a profile in that state. Synchronized settings can:
// the option ticked on one device arrives on another one that has not granted the permission.
// In the Firefox extension the save then stopped before it started, with no error: the button
// did nothing (SingleFile issue 1089 describes the same dead button after an import).
//
// The settings are stored through the message the import and the synchronization end with, sent
// from one of SingleFile's own pages, which is what makes this a level 3 spec. In the Chromium
// extension the option does not rely on that permission, and the test only checks the save.
//
// The second test is about what the sites receive in that state. When a resource answers 401,
// 403 or 404, the Firefox extension asks for it again with a private header that names the
// request, and a listener replaces that header with the Referer before the request leaves. The
// listener needs the permission: without it the header was sent as it was, with no Referer, so
// the retry could not succeed and the site was told which extension was asking. The page of the
// test and its image are served by two servers of the spec, on two origins, and the image
// always answers 403: the test reads the headers that server received.

import { createServer } from "node:http";
import { clearDownloads, waitForDownload } from "../expect/saved-page.mjs";

const CONTROL_PAGE = "src/ui/pages/batch-save-urls.html";
const PROFILE_NAME = "__Default_Settings__";
const OPTION_NAME = "passReferrerOnError";
const SAVE_TIMEOUT = 20000;
const REQUEST_ID_HEADER = "x-single-file-request-id";
const LOOPBACK_ADDRESS = "127.0.0.1";
const IMAGE_PATH = "/image.png";
const PAGE_DIRECTORY = "/articles/";
const REFERER_PERMISSIONS = ["webRequest", "webRequestBlocking"];

export const name = "referrer-permission";
export const level = 3;

export async function run({ session, fixtures, test }) {
	await test("a page is saved when the Referer option is on without its permission", async () => {
		const control = await session.openTab(session.singlefileURL(CONTROL_PAGE));
		let context;
		try {
			await session.evaluate(control, importExpression({ [OPTION_NAME]: true }));
			const stored = await session.evaluate(control, "browser.runtime.sendMessage({ method: \"config.getProfiles\" })" +
				".then(profiles => String(profiles[" + JSON.stringify(PROFILE_NAME) + "][" + JSON.stringify(OPTION_NAME) + "]))");
			// otherwise the save below would prove nothing
			if (stored != "true") {
				return "the option was not stored as on, found " + JSON.stringify(stored);
			}
			clearDownloads(session.downloadDir);
			context = await session.openTab(fixtures.url("simple.html"));
			await session.dispatch("save-page");
			try {
				await waitForDownload(session.downloadDir, { timeout: SAVE_TIMEOUT });
			} catch (error) {
				return "the page was not saved: " + error.message;
			}
			return undefined;
		} finally {
			// the defaults, for the specs that follow
			await session.evaluate(control, importExpression({}));
			await session.closeTab(control);
			if (context) {
				await session.closeTab(context);
			}
		}
	});

	await test("a resource refused by its site is not asked again with the private header of the extension", async () => {
		const requests = await saveRefusedImage(session);
		// the control: the save did ask the server for the image, or no header could be seen
		if (!requests.length) {
			return "the image was never requested";
		}
		const marked = requests.filter(headers => headers[REQUEST_ID_HEADER] !== undefined);
		return marked.length ? marked.length + " of the " + requests.length + " requests carried the header " + REQUEST_ID_HEADER : undefined;
	});

	// The other side of the same change: with the permission, the resource is still asked again,
	// and with the Referer. The page itself can only send its origin to another site, so a
	// Referer that holds the path of the page is the one the extension put there. The Chromium
	// extension has no such permission to grant.
	if (session.browserName == "firefox") {
		let grantedSession;
		try {
			grantedSession = await session.openVariant({ grantedPermissions: REFERER_PERMISSIONS });
		} catch (error) {
			await test("a browser starts with the permission the Referer option relies on", async () => error.message);
			return;
		}
		try {
			await test("with the permission, a refused resource is asked again with the Referer and without the private header", async () => {
				const requests = await saveRefusedImage(grantedSession);
				const problems = [];
				if (!requests.some(headers => (headers.referer || "").endsWith(PAGE_DIRECTORY))) {
					problems.push("no request carried the address of the page as its Referer: " + JSON.stringify(requests.map(headers => headers.referer)));
				}
				if (requests.some(headers => headers[REQUEST_ID_HEADER] !== undefined)) {
					problems.push("a request carried the header " + REQUEST_ID_HEADER);
				}
				return problems.join("; ") || undefined;
			});
		} finally {
			await grantedSession.close();
		}
	}
}

// Save a page whose only image is on another origin and always answers 403, with the option on.
// The answer is the list of the headers of each request the image server received.
async function saveRefusedImage(session) {
	const requests = [];
	const imageServer = await listen((request, response) => {
		requests.push(request.headers);
		response.writeHead(403, { "content-type": "text/plain" });
		response.end("forbidden");
	});
	// another host name than the one of the image, so that the image is cross-origin
	const pageServer = await listen((request, response) => {
		response.writeHead(200, { "content-type": "text/html" });
		response.end("<!doctype html><title>Refused image</title><img src=\"http://" + LOOPBACK_ADDRESS + ":" + imageServer.address().port + IMAGE_PATH + "\" width=\"10\" height=\"10\"><p>text</p>");
	});
	const control = await session.openTab(session.singlefileURL(CONTROL_PAGE));
	let context;
	try {
		await session.evaluate(control, importExpression({ [OPTION_NAME]: true }));
		clearDownloads(session.downloadDir);
		context = await session.openTab("http://localhost:" + pageServer.address().port + PAGE_DIRECTORY + "page.html");
		await session.dispatch("save-page");
		await waitForDownload(session.downloadDir, { timeout: SAVE_TIMEOUT });
		return requests;
	} finally {
		await session.evaluate(control, importExpression({}));
		await session.closeTab(control);
		if (context) {
			await session.closeTab(context);
		}
		imageServer.close();
		pageServer.close();
	}
}

function listen(handler) {
	return new Promise(resolve => {
		const server = createServer(handler);
		server.listen(0, LOOPBACK_ADDRESS, () => resolve(server));
	});
}

function importExpression(profile) {
	const config = { profiles: { [PROFILE_NAME]: profile }, rules: [] };
	return "browser.runtime.sendMessage({ method: \"config.importConfig\", config: " + JSON.stringify(config) + " }).then(() => \"done\")";
}
