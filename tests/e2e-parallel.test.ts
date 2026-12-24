import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

	it("deletes no vault, since none can be an extra worker's", async () => {
		mkdirSync(`${vault}-worker-2`);
		arrange();
		await removeWorkerInstances(process.env.OBSIDIAN_E2E_VAULT_PATH);
		expect(existsSync(`${vault}-worker-2`)).toBe(true);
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

	it("keeps a vault that has the name of a worker's but belongs to a live run", async () => {
		const other = `${vault}-worker-2`;
		mkdirSync(other);
		const release = await claimRun(other);
		try {
			await expect(removeWorkerInstances(vault)).rejects.toThrow("Another native test run is using");
			expect(existsSync(other)).toBe(true);
		} finally {
			release();
		}
		await removeWorkerInstances(vault);
		expect(existsSync(other)).toBe(false);
	}, 15_000);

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

	it("gives one vault one claim, whatever path leads to it", async () => {
		const real = path.join(root, "real");
		const link = path.join(root, "link");
		mkdirSync(real);
		symlinkSync(real, link);
		const release = await claimRun(path.join(real, path.basename(vault)));
		try {
			const other = path.join(link, path.basename(vault));
			await expect(claimRun(other)).rejects.toThrow("Another native test run is using");
			mkdirSync(other);
			await expect(claimRun(other)).rejects.toThrow("Another native test run is using");
		} finally {
			release();
		}
	}, 15_000);
});

// Every checkout here is a temporary one with a profile folder of its own, so
// the command cannot reach a real instance.
describe.runIf(platform === "linux")("pnpm run stop:e2e-obsidian", () => {
	/** A checkout with what an interrupted run leaves. Returns its first vault and what is left of it. */
	function checkout(vaultPrefix = "quickadd") {
		const dir = path.join(root, `test-${randomUUID()}`);
		const vaults = path.join(dir, ".obsidian-e2e-vaults");
		const config = (prefix: string) => `export default ${JSON.stringify({ pluginId: "quickadd", vaultPrefix: prefix, profileRoot: path.join(root, "profiles") })};`;
		const firstVault = path.join(vaults, `${vaultPrefix}-${path.basename(dir)}`);
		mkdirSync(`${firstVault}-worker-2`, { recursive: true });
		writeFileSync(path.join(dir, "obsidian-e2e.config.mjs"), config("quickadd"));
		writeFileSync(path.join(dir, "other.config.mjs"), config(vaultPrefix));
		return { dir, firstVault, hasLeftovers: () => existsSync(`${firstVault}-worker-2`) };
	}
	const stop = (cwd: string, ...args: string[]) =>
		spawnSync(process.execPath, [path.resolve("tests/e2e/stop.mjs"), ...args], { cwd, encoding: "utf8" });

	it.each(["--help", "-h", "-- --help"])("only prints help for %s", async (option) => {
		const args = option.split(" ");
		const here = checkout();
		const idle = stop(here.dir, ...args);
		expect(here.hasLeftovers()).toBe(true);
		expect(idle.stdout).toContain("obsidian-e2e stop [flags]");
		expect(idle.status).toBe(0);

		const release = await claimRun(here.firstVault);
		try {
			expect(stop(here.dir, ...args)).toMatchObject({ status: 0, stdout: idle.stdout });
		} finally {
			release();
		}
	}, 15_000);

	it.each([
		["an unknown option", ["--vualt", "x"], "Unknown option: --vualt"],
		["a stray word before --dry-run", ["now", "--dry-run"], "Unexpected argument: now"],
	])("stops nothing with %s", (_name, args, message) => {
		const here = checkout();
		const { stderr } = stop(here.dir, ...args);
		expect(here.hasLeftovers()).toBe(true);
		expect(stderr).toContain(message);
	});

	it.each([
		["--worktree <dir>", (dir: string) => ["--worktree", dir]],
		["--worktree=<dir>", (dir: string) => [`--worktree=${dir}`]],
	])("with %s, refuses for and cleans up that checkout only", async (_name, option) => {
		const here = checkout();
		const other = checkout();
		const release = await claimRun(other.firstVault);
		try {
			const live = stop(here.dir, ...option(other.dir));
			expect([here.hasLeftovers(), other.hasLeftovers()]).toEqual([true, true]);
			expect(live.stderr).toContain("Another native test run is using");
			expect(live.status).toBe(1);
		} finally {
			release();
		}
		const { status, stderr } = stop(here.dir, ...option(other.dir));
		expect(status, stderr).toBe(0);
		expect([here.hasLeftovers(), other.hasLeftovers()]).toEqual([true, false]);
	}, 15_000);

	it("finds the vault through --config", () => {
		const here = checkout("custom");
		expect(stop(here.dir, "--config=other.config.mjs").status).toBe(0);
		expect(here.hasLeftovers()).toBe(false);
	});
});
