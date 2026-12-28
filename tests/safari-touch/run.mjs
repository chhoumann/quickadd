import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { json } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import svelte from "esbuild-svelte";
import { svelteCompilerOptions } from "../../svelteCompilerOptions.mjs";

/** @type {import("svelte/compiler").MarkupPreprocessor} */
function removeAttachment({ content, filename }) {
	if (!filename || resolve(filename) !== resolve("src/gui/components/IconButton.svelte")) return;
	const attachment = "{@attach stopDragInit}";
	assert.equal(content.split(attachment).length, 2, `Expected exactly one ${attachment} in IconButton.svelte`);
	return { code: content.replace(attachment, "") };
}

/** @param {boolean} mutant */
async function bundle(mutant) {
	const { outputFiles } = await build({
		entryPoints: ["tests/safari-touch/fixture.ts"],
		alias: { obsidian: "./tests/safari-touch/icon.ts" },
		write: false,
		bundle: true,
		platform: "browser",
		mainFields: ["svelte", "browser", "module", "main"],
		conditions: ["module", "production"],
		plugins: [svelte({
			compilerOptions: svelteCompilerOptions,
			preprocess: mutant ? { markup: removeAttachment } : undefined,
		})],
	});
	assert.equal(outputFiles.length, 1, "Expected a single browser bundle");
	assert(outputFiles[0].contents.length, "Empty fixture bundle");
	return outputFiles[0].text;
}

/**
 * @param {Record<string, string>} bundles
 * @param {string} css
 */
function serve(bundles, css) {
	const server = createServer(async (req, res) => {
		res.setHeader("Cache-Control", "no-store");
		const path = req.url ?? "";
		const [, name, stage] = path.split("/");
		if (!Object.hasOwn(bundles, name)) return res.writeHead(404).end();
		if (req.method === "GET" && !stage) {
			res.setHeader("Content-Type", "text/html");
			return res.end(`<!doctype html>
				<meta name="viewport" content="width=device-width,initial-scale=1">
				<style>${css} body {display:grid;place-items:center;height:90dvh;margin:0}</style>
				<body class="is-mobile is-phone">
				<div id="zone"><div id="row" class="rightButtonsContainer"></div></div>
				<script src="/${name}/fixture.js"></script>`);
		}
		if (req.method === "GET" && stage === "fixture.js") {
			res.setHeader("Content-Type", "text/javascript");
			return res.end(bundles[name]);
		}
		if (req.method === "POST" && (stage === "ready" || stage === "result")) {
			try {
				server.emit(path, await json(req));
				return res.writeHead(204).end();
			} catch {
				return res.writeHead(400).end();
			}
		}
		res.writeHead(404).end();
	});
	return server;
}

/**
 * @param {import("node:http").Server} server
 * @param {string} path
 */
async function callback(server, path, timeoutMs = 60_000) {
	// Leave room for cold Safari startup, but bound simulator idle time on a missed tap.
	const signal = AbortSignal.timeout(timeoutMs);
	const [data] = await once(server, path, { signal }).catch(() => {
		throw Error(`No Safari callback for ${path}. Check the 402 x 714 portrait viewport and tap target.`);
	});
	return data;
}

/** @param {Record<string, string>} bundles */
export { bundle, callback, serve };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const args = process.argv.slice(2);
	if (args[0] === "--") args.shift();
	const { values } = parseArgs({ args, options: { "compile-only": { type: "boolean" } } });
	const bundles = { mutant: await bundle(true), original: await bundle(false) };
	assert(bundles.mutant !== bundles.original, "Mutation did not change the bundle");
	console.log("Compiled mutant and original", bundles.mutant.length, bundles.original.length);
	if (!values["compile-only"]) throw Error("Use tests/safari-touch/local.mjs for the local Simulator Safari gate.");
}
