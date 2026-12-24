// Which Vitest run owns the Obsidian instances of this checkout, and the only
// place that removes the instances a run started for its extra workers. Plain
// JavaScript, because `pnpm run stop:e2e-obsidian` runs it without a build step.
import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadRunnerConfig, resolveInstanceOptions, resolveProvisionOptions, stopInstance } from "obsidian-e2e/runner";

/**
 * Whether Vitest workers after the first may have an Obsidian of their own. On
 * macOS every instance opens a window on the desktop, and without a started
 * instance there is none to place the others next to. Everywhere else the suite
 * keeps to the first instance, whatever number of workers Vitest is told to use.
 *
 * @param {string | undefined} firstVault
 * @returns {firstVault is string}
 */
export function mayStartExtraInstances(firstVault) {
	return process.platform === "linux" && Boolean(firstVault);
}

/**
 * Makes this process the one that may start, stop and delete the instances that
 * belong to `firstVault`, or fails if a live run is. Returns the release.
 *
 * The claim is a Linux abstract socket: only one process can listen on a name,
 * and the kernel frees it when that process dies, however it dies. Without
 * extra instances there is nothing to claim.
 *
 * @param {string} firstVault
 * @returns {Promise<() => void>}
 */
export async function claimRun(firstVault) {
	if (!mayStartExtraInstances(firstVault)) return () => {};
	const name = createHash("sha256").update(path.resolve(firstVault)).digest("hex").slice(0, 16);
	// An interrupted Vitest needs a moment to exit. A live run outlasts any wait.
	for (const deadline = Date.now() + 2_000; ;) {
		const server = createServer();
		try {
			await new Promise((resolve, reject) => {
				server.once("error", reject);
				server.listen(`\0quickadd-e2e-${name}`, () => resolve(undefined));
			});
			server.unref();
			return () => { server.close(); };
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EADDRINUSE") throw error;
			if (Date.now() >= deadline) {
				throw new Error(`Another native test run is using ${firstVault}. Wait for it to finish, or interrupt it.`);
			}
			await sleep(100);
		}
	}
}

/**
 * The instance of Vitest worker 2 and up. Its vault sits next to the first one.
 *
 * @param {string} firstVault
 * @param {number} worker
 */
export async function workerInstance(firstVault, worker) {
	const config = await loadRunnerConfig(process.cwd());
	const vault = `${path.basename(firstVault)}-worker-${worker}`;
	const provision = resolveProvisionOptions({ vault, root: path.dirname(firstVault) }, config);
	return { config, options: resolveInstanceOptions(provision, {}, config) };
}

/**
 * Stops every worker instance next to `firstVault` and deletes its vault. Call
 * it only while holding the claim: nothing that is left then has an owner.
 *
 * @param {string} firstVault
 */
export async function removeWorkerInstances(firstVault) {
	const prefix = `${path.basename(firstVault)}-worker-`;
	const names = await readdir(path.dirname(firstVault)).catch(() => []);
	for (const name of names) {
		const worker = name.startsWith(prefix) ? name.slice(prefix.length) : "";
		if (!/^\d+$/.test(worker)) continue;
		const { options } = await workerInstance(firstVault, Number(worker));
		await stopInstance(options.instancePath, { profileRoot: options.profileRoot });
		await rm(options.vaultPath, { recursive: true, force: true });
	}
}
