import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "vitest/node";
import type {} from "vitest/config";
import { claimRun, removeWorkerInstances } from "./e2e/runOwner.mjs";

afterEach(() => vi.unstubAllEnvs());

// macOS stays at one worker: each instance opens a window.
describe.runIf(process.platform === "linux")("native suite in parallel", () => {
	// The suite mostly waits for Obsidian, so one file at a time takes almost
	// four times as long. This checks the config, not what a run passes on its
	// command line.
	it("is configured to run spec files in parallel once an instance is up", async () => {
		vi.stubEnv("VITEST_MAX_WORKERS", undefined);
		vi.stubEnv("OBSIDIAN_E2E_VAULT_PATH", "/tmp/vaults/quickadd");
		const { test } = await resolveConfig({ config: "vitest.e2e.config.mts" });
		expect(test.maxWorkers).toBeGreaterThan(1);
	});

	let root = "";
	let vault = "";
	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "quickadd-owner-"));
		vault = path.join(root, "quickadd-main");
		for (const name of ["quickadd-main", "quickadd-main-worker-2", "quickadd-main-worker-12", "quickadd-main-2", "quickadd-main-worker-x"]) {
			mkdirSync(path.join(root, name));
		}
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("removes only the vaults of extra workers", async () => {
		await removeWorkerInstances(vault);
		expect(readdirSync(root).sort()).toEqual(["quickadd-main", "quickadd-main-2", "quickadd-main-worker-x"]);
	});

	it("lets nobody else claim or stop a live run, and frees the claim when the run is killed", async () => {
		const owner = spawn(process.execPath, ["--input-type=module", "-e", `
			import { claimRun } from ${JSON.stringify(path.resolve("tests/e2e/runOwner.mjs"))};
			await claimRun(${JSON.stringify(vault)});
			console.log("claimed");
			setInterval(() => {}, 1000);
		`], { stdio: ["ignore", "pipe", "inherit"] });
		try {
			await once(owner.stdout, "data");
			await expect(claimRun(vault)).rejects.toThrow("Another native test run is using");
			const stop = spawnSync(process.execPath, ["tests/e2e/stop.mjs", "--vault", "quickadd-main", "--root", root], { encoding: "utf8" });
			expect(stop.status).toBe(1);
			expect(stop.stderr).toContain("Another native test run is using");
			expect(readdirSync(root)).toContain("quickadd-main-worker-2");
		} finally {
			owner.kill("SIGKILL");
		}
		const release = await claimRun(vault);
		release();
	}, 15_000);
});
