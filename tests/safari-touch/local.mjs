import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { bundle, callback, serve } from "./run.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const project = resolve(dirname(fileURLToPath(import.meta.url)), "local-project");
const temporary = await mkdtemp("/tmp/quickadd-safari-touch-");
const generated = join(temporary, "project");
let server;
let test;
let testExit;
let cleaned = false;

const waitForTestExit = async () => {
	if (!testExit) return;
	if (test && test.exitCode === null && test.signalCode === null && !test.killed) test.kill("SIGTERM");
	await Promise.race([
		testExit.catch(() => undefined),
		new Promise((resolve) => setTimeout(resolve, 5_000)),
	]);
	if (test && test.exitCode === null && test.signalCode === null) test.kill("SIGKILL");
	await testExit.catch(() => undefined);
};

const cleanup = async () => {
	if (cleaned) return;
	cleaned = true;
	await waitForTestExit();
	if (server?.listening) {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
	await rm(temporary, { recursive: true, force: true });
};
const onSignal = (signal) => {
	const code = signal === "SIGINT" ? 130 : 143;
	process.exitCode = code;
	void cleanup().finally(() => process.exit(code));
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);

try {
	await cp(project, generated, { recursive: true });
	const bundles = { mutant: await bundle(true), original: await bundle(false) };
	assert.notEqual(bundles.mutant, bundles.original, "Mutation did not change the bundle");
	const css = await readFile(join(root, "styles.css"), "utf8");
	server = serve(bundles, css);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address === "object");
	const endpoint = `${address.address}:${address.port}`;
	const testSource = join(generated, "UITests/SafariTouchUITests.swift");
	const source = await readFile(testSource, "utf8");
	await writeFile(testSource, source.replaceAll("__ENDPOINT__", endpoint));

	const xcodegen = spawn("xcodegen", ["generate"], { cwd: generated, stdio: "inherit" });
	if ((await once(xcodegen, "exit"))[0] !== 0) throw Error("xcodegen failed");
	test = spawn("/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild", [
		"test", "-project", join(generated, "SafariTouchGate.xcodeproj"), "-scheme", "SafariTouchUITests",
		"-destination", "platform=iOS Simulator,name=iPhone 18 Pro,OS=27.0",
		"-derivedDataPath", join(temporary, "derived"),
		"-only-testing:SafariTouchUITests/SafariTouchUITests/testSafariTouchFixtures",
	], { cwd: generated, env: { ...process.env, SAFARI_TOUCH_ENDPOINT: endpoint }, stdio: "inherit" });
	testExit = new Promise((resolve, reject) => {
		test.once("error", reject);
		test.once("exit", (code, signal) => resolve({ code, signal }));
	});
	for (const fixture of ["mutant", "original"]) {
		const page = await callback(server, `/${fixture}/ready`);
		const ua = /AppleWebKit\/([\d.]+).*Version\/([\d.]+).*Safari\/[\d.]+/.exec(page.userAgent);
		assert(ua, "Expected Safari on WebKit");
		assert(Number.isInteger(page.touchPoints) && page.touchPoints > 0, "Expected touch support");
		assert.equal(page.width, 402);
		assert.equal(page.height, 714);
		assert.equal(page.hit, true, "Button center failed hit testing");
		console.log(`Safari ${ua[2]} WebKit ${ua[1]} ${page.width}x${page.height} hit=${page.hit}`);
		const result = await callback(server, `/${fixture}/result`);
		console.log(fixture, result);
		assert.equal(result.errors, 0, "Safari page errors");
		assert.equal(result.touches, 1, "Expected one trusted touch on the button");
		if (fixture === "mutant") {
			assert.equal(result.leaked, 1, "Removing stopDragInit must leak one touchstart");
			console.log("mutant FAIL (expected)");
		} else {
			assert.equal(result.leaked, 0, "Button touchstart reached the draggable row");
			assert.equal(result.clicks, 1, "Expected one click");
			assert.equal(result.trustedClicks, 1, "Expected a trusted Safari click");
			console.log("original PASS");
		}
	}
	const outcome = await testExit;
	if (outcome.code !== 0 || outcome.signal) process.exitCode = outcome.code ?? 1;
} finally {
	process.removeListener("SIGINT", onSignal);
	process.removeListener("SIGTERM", onSignal);
	await cleanup();
}
