// Saves need a real http:// origin: file:// pages behave differently and data: pages
// have no filename to derive. A loopback static server keeps fixtures realistic.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const PAGES_DIR = fileURLToPath(new URL("./pages", import.meta.url));
const CONTENT_TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".png": "image/png",
	".pdf": "application/pdf",
	".svg": "image/svg+xml",
	".ttf": "font/ttf"
};
// pages whose title has to be chosen by the test rather than baked into a file
const TITLED_PATH = "/titled";
// a navigation that goes nowhere: the browser asks the page whether it may unload, gets this
// answer and leaves the page where it is, as it does for a link that turns into a download
const NO_CONTENT_PATH = "/no-content";
// a script that never comes: the page that asks for it is parsed and displayed, and goes on
// loading until it is left, which is the state of most pages a reader leaves quickly. It is a
// script and not an image because a save drops the scripts and fetches the images: with an image,
// the save itself would wait for an answer that never comes.
const PENDING_PATH = "/pending.js";
// the image for the case where that is the point: SingleFile waits for it as the page does
const PENDING_IMAGE_PATH = "/pending.png";
// an image that comes late the first time only: the page goes on loading for a while, and SingleFile
// gets it at once when it asks for it. The query keeps the uses apart.
const LATE_PATH = "/late.png";
const LATE_DELAY = 4000;
// a resource that has moved: the answer sends the browser to the path given in "to"
const REDIRECT_PATH = "/redirect";

export { startFixtureServer };

// only & and < can end the title element or start a reference; everything else has to
// reach the document byte for byte, because the filename is derived from it
function titledPage(title, pending, late) {
	const escaped = title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
	return "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>" + escaped
		+ "</title>\n</head>\n<body>\n<h1 id=\"marker\">FUNCTIONAL_FIXTURE_MARKER</h1>\n"
		+ (pending ? "<script async src=\"" + PENDING_PATH + "\"></script>\n" : "")
		+ (late ? "<img src=\"" + LATE_PATH + "?" + encodeURIComponent(title) + "\">\n" : "") + "</body>\n</html>\n";
}

function startFixtureServer() {
	const pendingResponses = new Set();
	const lateURLs = new Set();
	const server = createServer((request, response) => {
		const url = new URL(request.url, "http://127.0.0.1");
		// a policy passed in the query lets one fixture be served under many CSPs
		const extraHeaders = {};
		if (url.searchParams.has("csp")) {
			extraHeaders["content-security-policy"] = url.searchParams.get("csp");
		}
		if (url.pathname == NO_CONTENT_PATH) {
			response.writeHead(204).end();
			return;
		}
		if (url.pathname == PENDING_PATH || url.pathname == PENDING_IMAGE_PATH) {
			pendingResponses.add(response);
			response.on("close", () => pendingResponses.delete(response));
			return;
		}
		if (url.pathname == LATE_PATH) {
			const delay = lateURLs.has(request.url) ? 0 : LATE_DELAY;
			lateURLs.add(request.url);
			setTimeout(() => response.writeHead(404).end(), delay);
			return;
		}
		if (url.pathname == REDIRECT_PATH) {
			response.writeHead(302, { location: url.searchParams.get("to") || "/" }).end();
			return;
		}
		if (url.pathname == TITLED_PATH) {
			response.writeHead(200, { ...extraHeaders, "content-type": CONTENT_TYPES[".html"] });
			response.end(titledPage(url.searchParams.get("title") || "", url.searchParams.has("pending"), url.searchParams.has("late")));
			return;
		}
		// normalize before joining so a crafted path cannot escape the fixtures directory
		const relativePath = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
		const filePath = join(PAGES_DIR, relativePath);
		if (!filePath.startsWith(PAGES_DIR)) {
			response.writeHead(403).end();
			return;
		}
		try {
			const content = readFileSync(filePath);
			response.writeHead(200, {
				...extraHeaders,
				"content-type": CONTENT_TYPES[extname(filePath)] || "application/octet-stream"
			});
			response.end(content);
		} catch {
			response.writeHead(404).end();
		}
	});
	return new Promise(resolve => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			const origin = "http://127.0.0.1:" + port;
			resolve({
				url: path => origin + "/" + String(path).replace(/^\//, ""),
				// a page whose <title> is exactly what the caller asked for, which is what
				// the default filename template is built from
				titledURL: title => origin + TITLED_PATH + "?title=" + encodeURIComponent(title),
				// the same page, with a script that is never received: it never finishes loading
				pendingTitledURL: title => origin + TITLED_PATH + "?pending&title=" + encodeURIComponent(title),
				// the same page, with an image that delays the end of its loading
				lateTitledURL: title => origin + TITLED_PATH + "?late&title=" + encodeURIComponent(title),
				noContentURL: () => origin + NO_CONTENT_PATH,
				close: () => new Promise(done => {
					pendingResponses.forEach(response => response.destroy());
					server.close(done);
				})
			});
		});
	});
}
