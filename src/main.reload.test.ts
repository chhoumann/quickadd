// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "obsidian";
import QuickAdd from "./main";
import { DEFAULT_SETTINGS } from "./settings";
import { withDispatch } from "./engine/choiceChain";
import { createCaptureChoice } from "./types/choices/createChoice";
import { ConsoleErrorLogger } from "./logger/consoleErrorLogger";
import { GuiLogger } from "./logger/guiLogger";
import { log, LogManager } from "./logger/logManager";
import { getQuickAddInstance, setQuickAddInstance } from "./quickAddInstance";
import ObsidianIcon from "./gui/components/ObsidianIcon.svelte";
import { mountComponent } from "./gui/svelte/mountComponent";

// Disabling and enabling QuickAdd runs onunload and then onload again in the
// same module scope, so whatever onload registers globally has to be gone
// after onunload.
function loadedPlugin(): QuickAdd {
	const plugin = new (QuickAdd as unknown as new () => QuickAdd)();
	Object.assign(plugin, {
		app: new App(),
		settings: structuredClone(DEFAULT_SETTINGS),
		loadData: async () => structuredClone(DEFAULT_SETTINGS),
		saveData: async () => {},
	});
	// What onload registers.
	setQuickAddInstance(plugin);
	log.register(new ConsoleErrorLogger()).register(new GuiLogger());
	return plugin;
}

describe("unloading QuickAdd", () => {
	afterEach(() => {
		log.clear();
		setQuickAddInstance(undefined);
	});

	it("drops its loggers, so the next load does not log everything twice", () => {
		loadedPlugin().onunload();
		expect(LogManager.loggers).toEqual([]);

		loadedPlugin();
		expect(LogManager.loggers).toHaveLength(2);
	});

	it("clears the published plugin instance", () => {
		loadedPlugin().onunload();
		expect(() => getQuickAddInstance()).toThrow(/while QuickAdd is not loaded/);
	});

	it("removes the styles of the components it showed", () => {
		const plugin = loadedPlugin();
		mountComponent(document.createElement("div"), ObsidianIcon, { iconId: "trash", size: 16 });
		document.head.appendChild(Object.assign(document.createElement("style"), { id: "quickadd-1a2b3c" }));

		plugin.onunload();

		expect(document.head.querySelector("style")).toBeNull();
	});

	it("caches plugin.api across reads and clears the cache on onunload", () => {
		const plugin = loadedPlugin();
		const first = plugin.api;
		const second = plugin.api;

		expect(second).toBe(first);

		plugin.onunload();

		const afterUnload = plugin.api;
		expect(afterUnload).not.toBe(first);
		expect(plugin.api).toBe(afterUnload);
	});

	it("does not capture a transient dispatch chain when plugin.api is lazily initialized", async () => {
		const plugin = loadedPlugin();
		const choice = createCaptureChoice("Daily Note");
		choice.captureToActiveFile = true;
		plugin.settings.choices = [choice];

		const api = withDispatch({ chain: [choice] }, () => plugin.api);
		expect(plugin.api).toBe(api);

		// A later call outside that command dispatch must not falsely trip self-recursion.
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await expect(api.format("hello {{VALUE:who}}", { who: "world" })).resolves.toBe("hello world");
			await expect(api.format("next {{VALUE:who}}", { who: "again" })).resolves.toBe("next again");
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("isolates variables across overlapping plugin.api.format calls", async () => {
		const plugin = loadedPlugin();
		const [first, second] = await Promise.all([
			plugin.api.format("call={{VALUE:who}}", { who: "first" }),
			plugin.api.format("call={{VALUE:who}}", { who: "second" }),
		]);

		expect(first).toBe("call=first");
		expect(second).toBe("call=second");
	});

	it("reads the variables an earlier plugin.api.format call kept, and drops its own", async () => {
		const { api } = loadedPlugin();
		await api.format("{{VALUE:who}}", { who: "Ann" }, false);

		expect(await api.format("{{VALUE:who}} {{VALUE:what}}", { what: "reads" })).toBe("Ann reads");
		expect(await api.format("{{VALUE:who}} {{VALUE:what}}", { what: "writes" })).toBe("Ann writes");
	});

	it("preserves active command dispatch ancestry for plugin.api.executeChoice cycle detection", async () => {
		const plugin = loadedPlugin();
		const choice = createCaptureChoice("Loop");
		choice.captureToActiveFile = true;
		plugin.settings.choices = [choice];

		// Warm the cached API outside any dispatch first.
		const api = plugin.api;

		// A macro-triggered command synchronously calling plugin.api.executeChoice
		// must still inherit the active dispatch chain and catch self-recursion.
		const run = withDispatch({ chain: [choice] }, () =>
			api.executeChoice(choice.name),
		);
		await expect(run).rejects.toThrow(/calls itself: Loop -> Loop/);
	});
});
