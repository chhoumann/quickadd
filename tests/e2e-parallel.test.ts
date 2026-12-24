import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveConfig } from "vitest/node";
import type {} from "vitest/config";
import { claimRun, removeWorkerInstances } from "./e2e/runOwner.mjs";

const platform = process.platform;
function setPlatform(value: NodeJS.Platform) {
	Object.defineProperty(process, "platform", { value });
}

let root = "";
let vault = "";
beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "quickadd-owner-"));
	// An instance is found by this checkout and its vault's name, not by the
	// temporary root, so the name must never be one a checkout really uses.
	vault = path.join(root, `quickadd-test-${randomUUID()}`);
	vi.stubEnv("VITEST_MAX_WORKERS", undefined);
	vi.stubEnv("OBSIDIAN_E2E_VAULT_PATH", vault);
});
afterEach(() => {
	setPlatform(platform);
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

async function workers(cli: { maxWorkers?: number } = {}) {
	const { test } = await resolveConfig({ config: "vitest.e2e.config.mts", ...cli });
	return test.maxWorkers;
}

// macOS opens a window for every instance.
describe.each([
	["on macOS", () => setPlatform("darwin")],
	["without a started instance", () => vi.stubEnv("OBSIDIAN_E2E_VAULT_PATH", undefined)],
])("native suite %s", (_name, arrange) => {
	it("keeps to one worker, and to the first instance if Vitest is made to use more", async () => {
		arrange();
		expect(await workers()).toBe(1);
		expect(await workers({ maxWorkers: 4 })).toBe(1);

		// VITEST_MAX_WORKERS overrides any config, so a second worker can still exist.
		vi.stubEnv("OBSIDIAN_E2E_VAULT", "first");
		vi.resetModules();
		const { useWorkerInstance } = await import("./e2e/workerInstance");
		await useWorkerInstance(2);
		expect(process.env.OBSIDIAN_E2E_VAULT).toBe("first");
		expect(readdirSync(root)).toEqual([]);
	});
});

describe.runIf(platform === "linux")("native suite with a started instance on Linux", () => {
	// The suite mostly waits for Obsidian, so one file at a time takes almost
	// four times as long. This checks the config, not what a run passes on its
	// command line.
	it("is configured to run spec files in parallel", async () => {
		expect(await workers()).toBeGreaterThan(1);
	});

	it("removes only the vaults of extra workers", async () => {
		const name = path.basename(vault);
		for (const suffix of ["", "-worker-2", "-worker-12", "-2", "-worker-x"]) mkdirSync(vault + suffix);
		await removeWorkerInstances(vault);
		expect(readdirSync(root).sort()).toEqual([name, `${name}-2`, `${name}-worker-x`]);
	});

	it("lets nobody else claim or stop a live run, and frees the claim when the run is killed", async () => {
		mkdirSync(`${vault}-worker-2`);
		const owner = spawn(process.execPath, ["--input-type=module", "-e", `
			import { claimRun } from ${JSON.stringify(path.resolve("tests/e2e/runOwner.mjs"))};
			await claimRun(${JSON.stringify(vault)});
			console.log("claimed");
			setInterval(() => {}, 1000);
		`], { stdio: ["ignore", "pipe", "inherit"] });
		try {
			await once(owner.stdout, "data");
			await expect(claimRun(vault)).rejects.toThrow("Another native test run is using");
			const stop = spawnSync(process.execPath, ["tests/e2e/stop.mjs", "--vault", path.basename(vault), "--root", root], { encoding: "utf8" });
			expect(stop.status).toBe(1);
			expect(stop.stderr).toContain("Another native test run is using");
			expect(readdirSync(root)).toEqual([`${path.basename(vault)}-worker-2`]);
		} finally {
			owner.kill("SIGKILL");
		}
		const release = await claimRun(vault);
		release();
	}, 15_000);
});
