import { cp, rm } from "node:fs/promises";
import path from "node:path";
import { createObsidianClient, resolveObsidianEnvOptions } from "obsidian-e2e";
import {
	ensureObsidianInstance,
	isInstanceReady,
	loadRunnerConfig,
	resolveInstanceOptions,
	resolveProvisionOptions,
	stopInstance,
} from "obsidian-e2e/runner";

/**
 * Vitest runs one spec file per worker and numbers its workers from 1. Worker 1
 * uses the Obsidian that `obsidian-e2e start` printed the environment of. Every
 * other worker has its own, next to it: another vault, profile, CLI socket and
 * X display, so specs in different workers share no state.
 */
const FIRST_VAULT = process.env.OBSIDIAN_E2E_VAULT_PATH ?? "";
const FIRST_HOME = process.env.OBSIDIAN_E2E_OBSIDIAN_HOME ?? "";

async function workerInstance(worker: number) {
	const config = await loadRunnerConfig(process.cwd());
	const provision = resolveProvisionOptions(
		{ vault: `${path.basename(FIRST_VAULT)}-${worker}`, root: path.dirname(FIRST_VAULT) },
		config,
	);
	return { config, options: resolveInstanceOptions(provision, {}, config) };
}

/** Points this worker at its own Obsidian, starting it for the worker's first spec file. */
export async function useWorkerInstance(worker: number) {
	if (worker === 1) return;
	const { config, options } = await workerInstance(worker);
	const { vaultName, vaultPath, obsidianHome } = options;
	if (!await isInstanceReady(options)) {
		// Without DISPLAY the harness gives the instance an X display of its own.
		const env = { ...process.env };
		delete env.DISPLAY;
		await ensureObsidianInstance(options, config, {
			exec: { env },
			// The app version the first instance runs.
			obsidianConfigDir: path.join(FIRST_HOME, "Library", "Application Support", "obsidian"),
		});
	}
	Object.assign(process.env, {
		OBSIDIAN_E2E_VAULT: vaultName,
		OBSIDIAN_E2E_VAULT_PATH: vaultPath,
		OBSIDIAN_E2E_OBSIDIAN_HOME: obsidianHome,
	});
	if (process.env.OBSIDIAN_E2E_TEMPLATER === "1") await enableTemplater(vaultPath);
}

/** `.agents/run-e2e` installed the pinned Templater into the first vault. */
async function enableTemplater(vaultPath: string) {
	const plugin = path.join(".obsidian", "plugins", "templater-obsidian");
	for (const file of ["main.js", "manifest.json", "styles.css"]) {
		await cp(path.join(FIRST_VAULT, plugin, file), path.join(vaultPath, plugin, file));
	}
	const enabled = await createObsidianClient(resolveObsidianEnvOptions()).dev.evalJsonAsync<boolean>(`(async () => {
		await app.plugins.loadManifests();
		await app.plugins.enablePlugin("templater-obsidian");
		return Boolean(app.plugins.plugins["templater-obsidian"]);
	})()`);
	if (!enabled) throw new Error(`Could not enable Templater in ${vaultPath}`);
}

/** Stops the instances of workers 2 to `workers` and deletes their vaults. */
export async function removeWorkerInstances(workers: number) {
	for (let worker = 2; worker <= workers; worker++) {
		const { options } = await workerInstance(worker);
		await stopInstance(options.instancePath, { profileRoot: options.profileRoot });
		await rm(options.vaultPath, { recursive: true, force: true });
	}
}
