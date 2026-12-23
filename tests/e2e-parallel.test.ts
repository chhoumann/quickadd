import { afterEach, expect, it, vi } from "vitest";
import { resolveConfig } from "vitest/node";
import type {} from "vitest/config";

afterEach(() => vi.unstubAllEnvs());

// The native suite mostly waits for Obsidian, so one file at a time takes about
// three times as long. macOS stays at one worker: each instance opens a window.
it.runIf(process.platform === "linux")("runs native spec files in parallel once an instance is up", async () => {
	vi.stubEnv("OBSIDIAN_E2E_VAULT_PATH", "/tmp/vaults/quickadd");
	const { test } = await resolveConfig({ config: "vitest.e2e.config.mts" });
	expect(test.maxWorkers).toBeGreaterThan(1);
});
