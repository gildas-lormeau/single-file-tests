// Level 2 spec: styles and hidden content, in what only a browser and an extension show.
//
// - A rule of an @scope that selects a limit element matches nothing, but "&" in a rule nested in
//   it stands for that element: the nested rule applies and was removed with its parent.
// - An @scope in a rule in an @scope, and a :not() rule under a default @namespace: Chrome applies
//   them where Firefox does not, and the capture removed them for both.
// - The white space a shadow root starts with was lost, which shows inside a <pre>.
// - The text given to replaceSync keeps an @import the browser ignores; saved as a <style>, the
//   import was read again. The page script of the extension records that text.
// - A second set of titled stylesheets is not applied by the browser, and was saved alone.
// - In a shadow root, ":not(.dark i)" does not see a ".dark" element outside the root.
// - A datalist is never displayed, and was saved without the options its input suggests.
//
// What the saved markup looks like for each case is tested in single-file-core (stylesheet-sets.js,
// scope-nested-in-rule.js, hidden-empty-boxes.js, stylesheet-rules-source-text.js).

import { waitForDownload, clearDownloads, readSavedPage } from "../expect/saved-page.mjs";

const FIXTURE = "style-fidelity.html";

export const name = "style-fidelity";
export const level = 2;

export async function run({ session, fixtures, test }) {
	let content = "";

	await test("the fixture is saved", async () => {
		clearDownloads(session.downloadDir);
		const context = await session.openTab(fixtures.url(FIXTURE));
		await session.dispatch("save-page");
		content = readSavedPage(await waitForDownload(session.downloadDir));
		await session.closeTab(context);
		return content.includes("class=set") || content.includes("class=\"set\"") ? undefined : "the saved page has no content";
	});

	await test("a rule nested in a scoped rule selecting a limit element is kept", async () =>
		content.includes("@scope (.b) to (.c){:scope .c{&+.a{color:red}}}") ? undefined : "the nested rule is missing: " + styles());

	await test("a scope in a rule in a scope is kept", async () =>
		content.includes("@scope (.o){.p{@scope (.s){#q{background:red}}}}") ? undefined : "the scope is missing: " + styles());

	await test("a :not() rule under a default namespace is kept", async () =>
		content.includes(":not(.c .a){fill:green}") ? undefined : "the rule is missing: " + styles());

	await test("a shadow root keeps the white space it starts with", async () =>
		/<span id="?space"?><template shadowrootmode="?open"?>\n\n<span>x<\/span>/.test(content) ? undefined : "the white space is missing");

	await test("the @import of a constructed stylesheet is not saved", async () =>
		(content.includes("p{color:green}") ? undefined : "the adopted rule is missing")
		|| (content.includes("outline") || content.includes("style-imported.css") ? "the import was saved" : undefined));

	await test("only the preferred set of titled stylesheets is saved", async () =>
		(content.includes(".set{color:green}") ? undefined : "the preferred stylesheet is missing")
		|| (content.includes(".set{color:red}") ? "the stylesheet of the other set was saved" : undefined));

	await test("a :not() rule of a shadow root reaching outside the root is kept", async () =>
		(content.includes("i:not(.dark i){color:green}") ? undefined : "the rule excluding an ancestor outside the root is missing")
		|| (content.includes("i:not(*>i){margin:0}") ? undefined : "the rule excluding a child of any element is missing")
		|| (content.includes(".none:not(.x)") ? "an unused rule with a simple :not() was not removed" : undefined));

	await test("a datalist keeps its options", async () =>
		/<datalist id="?choices"?><option value="?one"?><option value="?two"?>/.test(content) ? undefined : "the options are missing");

	function styles() {
		return Array.from(content.matchAll(/<style[^>]*>([^<]*)<\/style>/g)).map(match => match[1]).join(" | ").substring(0, 600);
	}
}
