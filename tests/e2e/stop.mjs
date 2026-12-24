// `pnpm run stop:e2e-obsidian`: `obsidian-e2e stop`, plus the instances that an
// interrupted run left for its extra workers. Refuses while a run is live.
import path from "node:path";
import {
	loadRunnerConfig,
	parseArgs,
	resolveProvisionOptions,
	runObsidianE2ECli,
	SHARED_BOOLEAN_OPTIONS,
	SHARED_VALUE_OPTIONS,
} from "obsidian-e2e/runner";
import { claimRun, removeWorkerInstances } from "./runOwner.mjs";

// obsidian-e2e knows neither `-h` nor `--option=value`.
const args = process.argv.slice(2).flatMap((arg) => {
	if (arg === "-h") return ["--help"];
	const [name, ...value] = arg.split("=");
	return value.length > 0 && name in SHARED_VALUE_OPTIONS ? [name, value.join("=")] : [arg];
});

async function stop() {
	// The parser of obsidian-e2e, so a mistyped option fails before anything stops.
	const { options, rest } = parseArgs(args, {
		valueOptions: SHARED_VALUE_OPTIONS,
		booleanOptions: { ...SHARED_BOOLEAN_OPTIONS, "--dry-run": "dryRun", "--prune": "prune" },
	});
	// It ignores everything after a stray word, such as a `--dry-run`.
	if (rest.length > 0) throw new Error(`Unexpected argument: ${rest[0]}`);
	const obsidianE2EStop = () => runObsidianE2ECli(["stop", ...args]);
	if (options.help) return obsidianE2EStop();

	/** @param {string} key */
	const value = (key) => /** @type {string | undefined} */ (options[key]);
	const worktree = path.resolve(value("worktree") ?? ".");
	const config = await loadRunnerConfig(worktree, value("config"));
	const { vaultPath } = resolveProvisionOptions({ vault: value("vault"), root: value("root"), worktree }, config);
	const release = await claimRun(vaultPath);
	if (!options.dryRun) await removeWorkerInstances(vaultPath, worktree);
	const code = await obsidianE2EStop();
	release();
	return code;
}

try {
	process.exitCode = await stop();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
