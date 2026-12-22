import { it, expect, vi, afterEach } from "vitest";
import type { App } from "obsidian";
import { waitForSync } from "./captureSync";

afterEach(() => { vi.useRealTimers(); });
function vault(getStatus: () => string, isConnected = () => true) {
	const sync = { enabled: true, instance: { getStatus, server: { isConnected } } };
	return { internalPlugins: { plugins: { sync } } } as unknown as App;
}

it("requires a stable connection even if already reporting synced", async () => {
	vi.useFakeTimers();
	const pending = waitForSync(vault(() => "synced", () => false));
	await vi.advanceTimersByTimeAsync(10000);
	expect(await pending).toContain("10s");
});
it("waits for a completed cycle", async () => {
	vi.useFakeTimers();
	let status = "syncing";
	const pending = waitForSync(vault(() => status), 2);
	await vi.advanceTimersByTimeAsync(1000);
	status = "synced";
	await vi.advanceTimersByTimeAsync(500);
	expect(await pending).toBeNull();
});
it.each(["paused", "error", "unknown"])("fails safely for %s", async status => {
	expect(await waitForSync(vault(() => status))).toBeTruthy();
});
