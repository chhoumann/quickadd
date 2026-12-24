import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { mayStartExtraInstances } from "./tests/e2e/runOwner.mjs";

// One Obsidian per worker (tests/e2e/workerInstance.ts). An instance mostly
// waits: it averages 0.4 CPU and 0.6 GB, so two fit one CPU. Six finish the suite
// in about the time of its longest file, so more only cost memory.
const parallel = mayStartExtraInstances(process.env.OBSIDIAN_E2E_VAULT_PATH);

export default defineConfig({
	test: {
		include: ["tests/e2e/**/*.test.ts"],
		globalSetup: ["tests/e2e/globalSetup.ts"],
		// In order: the instance file decides which Obsidian the rest talks to.
		setupFiles: ["tests/e2e/instanceSetup.ts", "tests/e2e/setup.ts"],
		sequence: { setupFiles: "list" },
		testTimeout: 60_000,
		hookTimeout: 30_000,
		fileParallelism: parallel,
		maxWorkers: parallel ? Math.min(6, 2 * availableParallelism()) : 1,
	},
});
