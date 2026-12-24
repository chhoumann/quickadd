// `pnpm run stop:e2e-obsidian`: `obsidian-e2e stop`, plus the instances that an
// interrupted run left for its extra workers. Refuses while a run is live.
import { parseArgs } from "node:util";
import { loadRunnerConfig, resolveProvisionOptions, runObsidianE2ECli } from "obsidian-e2e/runner";
import { claimRun, removeWorkerInstances } from "./runOwner.mjs";

// pnpm passes the `--` of `pnpm run stop:e2e-obsidian -- <options>` through.
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const { values } = parseArgs({
	args,
	strict: false,
	options: { vault: { type: "string" }, root: { type: "string" }, "dry-run": { type: "boolean" } },
});

try {
	const config = await loadRunnerConfig(process.cwd());
	const { vaultPath } = resolveProvisionOptions(
		/** @type {{ vault?: string, root?: string }} */ ({ vault: values.vault, root: values.root }),
		config,
	);
	const release = await claimRun(vaultPath);
	if (!values["dry-run"]) await removeWorkerInstances(vaultPath);
	process.exitCode = await runObsidianE2ECli(["stop", ...args]);
	release();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
