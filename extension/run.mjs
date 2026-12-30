/* eslint-disable no-console */

// Runner for the functional extension suite. The browser matrix lives here so specs
// never mention a browser: each spec receives a session and runs unchanged on both.
//
//   node extension/run.mjs                    both browsers, every spec, as three groups of specs
//                                             per browser, all running at the same time
//   node extension/run.mjs --shards=1         every spec in this process, one session per browser
//   node extension/run.mjs --sequential       both browsers, one after the other
//   node extension/run.mjs --browser=firefox  one browser
//   node extension/run.mjs --spec=save-page   one spec
//   node extension/run.mjs --shard=2/3        the second of three groups of specs
//   node extension/run.mjs --headful          watch it happen
//   node extension/run.mjs --release          test the packaged build, not the working tree

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openSession, BROWSERS } from "./driver/session.mjs";
import { startFixtureServer } from "./fixtures/server.mjs";

const SPECS_DIR = fileURLToPath(new URL("./specs", import.meta.url));

// Rough duration of the slow specs, in seconds, measured on the CI runners on 2026-12-30. It only
// serves to split the specs into groups of similar length for --shard: a wrong or missing figure
// makes a group slower, it never drops a spec. Add a spec here when it takes more than about 8
// seconds. A spec that is much longer in one browser, often because it only has tests for that one,
// gets a figure for each.
const SPEC_WEIGHTS = {
	"autosave": 112,
	"proof": 92,
	"failed-save": 76,
	"proofs-page": 67,
	"autosave-tabs": { firefox: 64, chromium: 36 },
	"pending-pause": { firefox: 18, chromium: 59 },
	"pending-resources": 51,
	"selection-in-shadow-root": 41,
	"archive-builder": 38,
	"autosave-navigation": 36,
	"options": 34,
	"autosave-discard": { firefox: 13, chromium: 35 },
	"cancelled-download": { firefox: 1, chromium: 30 },
	"tabs-archive": 28,
	"bom": 26,
	"print-stylesheets": 20,
	"autosave-dates": 19,
	"undated-archive": 18,
	"filename": 17,
	"tab-group-archive": 14,
	"infobar-prompt": 13,
	"recorded-characters": 13,
	"tabs-archive-states": 13,
	"infobar-display": 13,
	"proof-private": { firefox: 13, chromium: 1 },
	"capture-page": 12,
	"singlefile-variables": 11,
	"selection-cancel": 10,
	"capture-refused": 9,
	"csp": 9,
	"rest-form-api": 9,
	"invalid-rules": 8,
	"linked-images": 8,
	"referrer-permission": { firefox: 9, chromium: 4 }
};
const DEFAULT_SPEC_WEIGHT = 4;
// Measured on a MacBook Pro M2 on 2026-12-05, both browsers, every spec: 405 seconds with three
// groups for one browser and then three for the other, 214 seconds with the six at the same time.
const DEFAULT_SHARD_COUNT = 3;
const TOTALS_PATTERN = /^(?:PASSED|FAILED) \((\d+) passed, (\d+) failed(?:, (\d+) known)?\)$/m;

const options = parseArguments(process.argv.slice(2));
const browsers = options.browser ? [options.browser] : BROWSERS;
let failures = 0;
let passes = 0;
let known = 0;

const shardCount = getShardCount();
if (shardCount > 1) {
	await runShards();
	reportTotals();
}
const specNames = selectSpecs();

const fixtures = await startFixtureServer();
try {
	if (browsers.length == 1 || options.sequential) {
		for (const browserName of browsers) {
			await runBrowser(browserName, console.log);
		}
	} else {
		// The browsers share nothing but the fixture server, so they run together. The report
		// of each one is kept and printed in one piece when it ends: lines of two browsers
		// mixed together could not be read.
		console.log("running " + browsers.join(" and ") + " at the same time, each report is printed when its browser ends");
		await Promise.all(browsers.map(async browserName => {
			const lines = [];
			try {
				await runBrowser(browserName, line => lines.push(line));
			} finally {
				console.log(lines.join("\n"));
			}
		}));
	}
} finally {
	await fixtures.close();
}
reportTotals();

function reportTotals() {
	console.log("\n" + (failures ? "FAILED" : "PASSED") + " (" + passes + " passed, " + failures + " failed"
		+ (known ? ", " + known + " known" : "") + ")");
	process.exit(failures ? 1 : 0);
}

// A full run takes several minutes in one process, because the specs of a browser run one after
// the other in one session. So a run that is not narrowed by --spec or --shard is split: this
// process starts itself once per browser and per group of specs, with --browser and --shard,
// and adds up what the children report. Nobody has to remember to do it by hand. The children
// share nothing: each one starts its own fixture server and its own browser.
//
// A headful run stays in one process (several windows of the same browser cannot be watched),
// and so does a run on the packaged builds, which gates a release: --shards=n asks for the
// split there too, --shards=1 refuses it everywhere.
function getShardCount() {
	if (options.shards !== undefined) {
		const count = Number(options.shards);
		if (!Number.isInteger(count) || count < 1) {
			console.log("FAILED: --shards expects a number of groups, 1 or more, got " + options.shards);
			process.exit(1);
		}
		if (count > 1 && options.shard !== undefined) {
			console.log("FAILED: --shards starts the groups itself, it cannot be used with --shard");
			process.exit(1);
		}
		return count;
	}
	return options.spec || options.shard !== undefined || options.headful || options.release ? 1 : DEFAULT_SHARD_COUNT;
}

async function runShards() {
	const passedArguments = process.argv.slice(2).filter(argument => !/^--(shards|browser|sequential)(=|$)/.test(argument));
	const runs = browsers.flatMap(browserName => Array.from({ length: shardCount }, (_, index) =>
		({ browserName, shard: (index + 1) + "/" + shardCount })));
	console.log("running " + shardCount + " groups of specs per browser" + (options.sequential ? ", one browser after the other" : " at the same time")
		+ ", each report is printed when its group ends");
	if (options.sequential) {
		for (const browserName of browsers) {
			await Promise.all(runs.filter(run => run.browserName == browserName).map(run => runShard(run, passedArguments)));
		}
	} else {
		await Promise.all(runs.map(run => runShard(run, passedArguments)));
	}
}

// The report of a child ends with the totals line this runner prints. A child that ends without
// one did not run its specs (it crashed, or it was killed): that is a failure of its own, and
// so is a child whose exit code contradicts its totals.
function runShard({ browserName, shard }, passedArguments) {
	return new Promise(resolve => {
		const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...passedArguments, "--browser=" + browserName, "--shard=" + shard],
			{ stdio: ["ignore", "pipe", "pipe"] });
		const chunks = [];
		child.stdout.on("data", chunk => chunks.push(chunk));
		child.stderr.on("data", chunk => chunks.push(chunk));
		child.on("error", error => chunks.push(Buffer.from("FAIL [" + browserName + "] group " + shard + " could not start: " + error.message + "\n")));
		child.on("close", code => {
			const report = Buffer.concat(chunks).toString().trimEnd();
			const totals = TOTALS_PATTERN.exec(report);
			console.log("\n##### " + browserName + ", group " + shard + " #####\n" + report);
			if (totals) {
				passes += Number(totals[1]);
				failures += Number(totals[2]);
				known += Number(totals[3] || 0);
			}
			if (!totals || (code !== 0) != (Number(totals[2]) > 0)) {
				failures++;
				console.log("FAIL [" + browserName + "] group " + shard + " ended with code " + code + (totals ? ", which its totals contradict" : " and no totals"));
			}
			resolve();
		});
	});
}

async function runBrowser(browserName, log) {
	const test = (label, body, testOptions) => runTest(log, label, body, testOptions);
	log("\n=== " + browserName + " ===");
	let session;
	try {
		session = await openSession(browserName, { headless: !options.headful, release: Boolean(options.release) });
	} catch (error) {
		failures++;
		log("FAIL [" + browserName + "] could not open a session: " + error.message);
		return;
	}
	// say which build was graded: a run that is going to gate a release is a record, and
	// "it passed" means nothing without this line
	log("   testing " + (session.releaseZip || session.extensionPath));
	if (session.releaseStaleness) {
		log("   WARNING this package is stale: " + session.releaseStaleness);
	}
	try {
		for (const specName of specNames) {
			const spec = await import(new URL("./specs/" + specName, import.meta.url));
			log("-- " + spec.name + " (level " + spec.level + ")");
			try {
				await spec.run({ session, fixtures, test });
			} catch (error) {
				failures++;
				log("FAIL [" + browserName + "] " + spec.name + " aborted: " + error.message);
			}
		}
	} finally {
		await session.close();
	}
}

// A spec reports a failure by returning a reason; returning nothing means it passed.
//
// A test may be marked `known`, meaning it asserts the behaviour SingleFile should have
// and documents the defect that stops it. Failing then reports KNOWN and does not make
// the run red. Passing does, because a known failure that starts passing means the defect
// is fixed and the marker is now lying about the code.
async function runTest(log, label, body, { known: knownReason } = {}) {
	const started = Date.now();
	let problem;
	try {
		problem = await body();
	} catch (error) {
		problem = error.message;
	}
	const elapsed = Math.round((Date.now() - started) / 100) / 10 + "s";
	if (problem && knownReason) {
		known++;
		log("  KNOWN " + label + " (" + elapsed + ")\n        " + problem + "\n        known: " + knownReason);
	} else if (problem) {
		failures++;
		log("  FAIL " + label + " (" + elapsed + ")\n        " + problem);
	} else if (knownReason) {
		failures++;
		log("  FAIL " + label + " (" + elapsed + ")\n        this is marked known but passed; drop the marker: "
			+ knownReason);
	} else {
		passes++;
		log("  PASS " + label + " (" + elapsed + ")");
	}
}

function listSpecs() {
	return readdirSync(SPECS_DIR)
		.filter(name => name.endsWith(".spec.mjs"))
		.filter(name => !options.spec || name.startsWith(options.spec))
		.sort();
}

// --shard=i/n keeps one group out of n, so that n runs started with i from 1 to n cover
// every spec exactly once. The CI workflows of the extensions use it to run the suite on
// several machines at the same time. The groups are built by handing the specs out from
// the slowest to the fastest, each one to the group that is the shortest so far, which
// gives the same groups on every machine. A group runs its specs in the usual order.
function selectSpecs() {
	const names = listSpecs();
	if (options.shard === undefined) {
		return names;
	}
	const match = /^(\d+)\/(\d+)$/.exec(options.shard);
	const index = match && Number(match[1]);
	const count = match && Number(match[2]);
	if (!match || index < 1 || index > count) {
		console.log("FAILED: --shard expects i/n with 1 <= i <= n, got " + options.shard);
		process.exit(1);
	}
	const weight = name => {
		const specWeight = SPEC_WEIGHTS[name.replace(/\.spec\.mjs$/, "")] || DEFAULT_SPEC_WEIGHT;
		return typeof specWeight == "number" ? specWeight : browsers.reduce((total, browserName) => total + specWeight[browserName], 0) / browsers.length;
	};
	const groups = Array.from({ length: count }, () => ({ names: [], weight: 0 }));
	[...names].sort((first, second) => weight(second) - weight(first) || (first < second ? -1 : 1)).forEach(name => {
		const group = groups.reduce((shortest, candidate) => candidate.weight < shortest.weight ? candidate : shortest);
		group.names.push(name);
		group.weight += weight(name);
	});
	const selected = groups[index - 1].names.sort();
	console.log("shard " + options.shard + ": " + selected.map(name => name.replace(/\.spec\.mjs$/, "")).join(", "));
	return selected;
}

function parseArguments(argv) {
	const parsed = { headful: false };
	argv.forEach(argument => {
		const match = /^--([^=]+)(?:=(.*))?$/.exec(argument);
		if (match) {
			parsed[match[1]] = match[2] === undefined ? true : match[2];
		}
	});
	return parsed;
}
