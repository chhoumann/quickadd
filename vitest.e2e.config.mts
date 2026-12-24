import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// One Obsidian per worker (tests/e2e/workerInstance.ts). An instance mostly
// waits: it averages 0.4 CPU and 0.6 GB, so two fit one CPU. Six finish the suite
// in about the time of its longest file, so more only cost memory. On macOS every
// instance opens a window on the desktop, and without a started instance there is
// none to place the others next to.
const canStartInstances = process.platform === "linux" && Boolean(process.env.OBSIDIAN_E2E_VAULT_PATH);

export default defineConfig({
	test: {
		include: ["tests/e2e/**/*.test.ts"],
		globalSetup: ["tests/e2e/globalSetup.ts"],
		// In order: the instance file decides which Obsidian the rest talks to.
		setupFiles: ["tests/e2e/instanceSetup.ts", "tests/e2e/setup.ts"],
		sequence: { setupFiles: "list" },
		testTimeout: 60_000,
		hookTimeout: 30_000,
		maxWorkers: canStartInstances ? Math.min(6, 2 * availableParallelism()) : 1,
	},
});
