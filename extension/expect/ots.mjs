// A reader of detached OpenTimestamps files and a calendar server, for the specs of the proof of
// existence. They come from the tests of single-file-cli (test/ots.js). The reader shares no code
// with the module that writes the files (core/opentimestamps.js in single-file-core): it executes
// the operations of the file from the digest it holds, as a verifier does, and returns the message
// each attestation commits to. The server answers like a public calendar and keeps what it
// committed to, so a spec can check that the file leads from the saved bytes to that commitment.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";

const HEADER_MAGIC = Buffer.concat([Buffer.from([0x00]), Buffer.from("OpenTimestamps"), Buffer.from([0x00, 0x00]), Buffer.from("Proof"), Buffer.from([0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94])]);
const PENDING_ATTESTATION_TAG = Buffer.from("83dfe30d2ef90c8e", "hex");
const BITCOIN_ATTESTATION_TAG = Buffer.from("0588960d73d71901", "hex");
// 834616 in the variable-length encoding of the format
const BLOCK_HEIGHT = 834616;
const BLOCK_HEIGHT_BYTES = Buffer.from([0xb8, 0xf8, 0x32]);
const NODE_LENGTH = 32;
const TIMESTAMP_PATH_PREFIX = "/timestamp/";
const DIGEST_LENGTH = 32;
const SUFFIX_LENGTH = 8;
const LOOPBACK_ADDRESS = "127.0.0.1";

export { readProof, startCalendar, sha256, BLOCK_HEIGHT };

function sha256(data) {
	return createHash("sha256").update(data).digest();
}

function readProof(proof) {
	proof = Buffer.from(proof);
	if (!proof.subarray(0, HEADER_MAGIC.length).equals(HEADER_MAGIC)) {
		throw new Error("not a detached timestamp file");
	}
	let offset = HEADER_MAGIC.length;
	const readByte = () => {
		if (offset >= proof.length) {
			throw new Error("truncated file");
		}
		return proof[offset++];
	};
	const readBytes = length => {
		if (offset + length > proof.length) {
			throw new Error("truncated file");
		}
		offset += length;
		return proof.subarray(offset - length, offset);
	};
	const readVarBytes = () => {
		let length = 0, shift = 0, byte;
		do {
			byte = readByte();
			length |= (byte & 0x7f) << shift;
			shift += 7;
		} while (byte & 0x80);
		return readBytes(length);
	};
	const attestations = [];
	const readBranch = (tag, message) => {
		if (tag == 0x00) {
			const attestationTag = readBytes(8);
			const payload = readVarBytes();
			if (attestationTag.equals(PENDING_ATTESTATION_TAG)) {
				attestations.push({ message, url: payload.subarray(1, 1 + payload[0]).toString() });
			} else if (attestationTag.equals(BITCOIN_ATTESTATION_TAG)) {
				// the height is only compared with the one the calendar of the tests writes
				attestations.push({ message, height: payload.equals(BLOCK_HEIGHT_BYTES) ? BLOCK_HEIGHT : undefined });
			} else {
				throw new Error("unexpected attestation " + attestationTag.toString("hex"));
			}
		} else if (tag == 0xf0) {
			readTimestamp(Buffer.concat([message, readVarBytes()]));
		} else if (tag == 0xf1) {
			readTimestamp(Buffer.concat([readVarBytes(), message]));
		} else if (tag == 0x08) {
			readTimestamp(sha256(message));
		} else {
			throw new Error("unexpected tag " + tag);
		}
	};
	const readTimestamp = message => {
		let tag = readByte();
		while (tag == 0xff) {
			readBranch(readByte(), message);
			tag = readByte();
		}
		readBranch(tag, message);
	};
	const version = readByte();
	const hashTag = readByte();
	const digest = Buffer.from(readBytes(DIGEST_LENGTH));
	readTimestamp(digest);
	if (offset != proof.length) {
		throw new Error("bytes after the timestamp");
	}
	return { version, hashTag, digest, attestations };
}

// getResponse replaces the answer of the server for the cases where it misbehaves: `{ status, body }`,
// or `{ hang: true }` for a server that takes the request and never answers.
//
// A proof is pending until its commitment is in a Bitcoin block. The server is asked for the rest
// of the path with a GET of the commitment: it answers 404, as a public calendar does while the
// block is not there, until confirm() is called. It then answers with a path like the one to a
// block (two levels of a tree of SHA-256 and the attestation of a block) and keeps in `roots`
// where each path leads.
//
// getUpgradeResponse replaces the answer to that GET: `{ status }` for a server that fails, and
// `{ hang: true }` for one that takes the request and never answers.
//
// hostname is the name the server gives itself in the proofs, and in `url`. It listens on the
// loopback address, which the browsers also reach under any name ending with ".localhost".
async function startCalendar({ getResponse, getUpgradeResponse, hostname = LOOPBACK_ADDRESS } = {}) {
	const requests = [], upgradeRequests = [], roots = [];
	let confirmed = false;
	const server = createServer((request, response) => {
		const chunks = [];
		request.on("data", chunk => chunks.push(chunk));
		request.on("end", () => {
			if (request.method == "GET") {
				upgradeRequests.push({ path: request.url, headers: request.headers });
				const upgradeResponse = getUpgradeResponse && getUpgradeResponse();
				if (upgradeResponse && upgradeResponse.hang) {
					return;
				}
				if (upgradeResponse) {
					response.writeHead(upgradeResponse.status).end("unavailable");
					return;
				}
				if (confirmed && request.url.startsWith(TIMESTAMP_PATH_PREFIX)) {
					const message = Buffer.from(request.url.slice(TIMESTAMP_PATH_PREFIX.length), "hex");
					const left = randomBytes(NODE_LENGTH), right = randomBytes(NODE_LENGTH);
					roots.push(sha256(Buffer.concat([sha256(Buffer.concat([left, message])), right])));
					response.writeHead(200, { "content-type": "application/vnd.opentimestamps.v1" }).end(Buffer.concat([
						Buffer.from([0xf1, NODE_LENGTH]), left, Buffer.from([0x08]), Buffer.from([0xf0, NODE_LENGTH]), right, Buffer.from([0x08]),
						Buffer.from([0x00]), BITCOIN_ATTESTATION_TAG, Buffer.from([BLOCK_HEIGHT_BYTES.length]), BLOCK_HEIGHT_BYTES
					]));
				} else {
					response.writeHead(404).end("Pending confirmation in Bitcoin blockchain");
				}
				return;
			}
			const commitment = Buffer.concat(chunks);
			const suffix = randomBytes(SUFFIX_LENGTH);
			const url = "http://" + hostname + ":" + server.address().port;
			const payload = Buffer.concat([Buffer.from([url.length]), Buffer.from(url)]);
			const timestamp = Buffer.concat([
				Buffer.from([0xf0, SUFFIX_LENGTH]), suffix, Buffer.from([0x08]),
				Buffer.from([0x00]), PENDING_ATTESTATION_TAG, Buffer.from([payload.length]), payload
			]);
			requests.push({ method: request.method, path: request.url, headers: request.headers, commitment, message: sha256(Buffer.concat([commitment, suffix])) });
			const { status = 200, body = timestamp, hang } = getResponse ? getResponse(timestamp) : {};
			if (hang) {
				return;
			}
			response.writeHead(status, { "content-type": "application/vnd.opentimestamps.v1" }).end(body);
		});
	});
	await new Promise(resolve => server.listen(0, LOOPBACK_ADDRESS, resolve));
	return {
		url: "http://" + hostname + ":" + server.address().port,
		port: server.address().port,
		requests,
		upgradeRequests,
		roots,
		confirm: (value = true) => confirmed = value,
		// a request left without an answer would keep the server open
		close: () => new Promise(resolve => {
			server.close(resolve);
			server.closeAllConnections();
		})
	};
}
