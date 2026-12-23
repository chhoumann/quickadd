import { expect, it } from "vitest";
import { createCaptureChoice, createMacroChoice, createMultiChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createWaitCommand } from "../../src/types/macros/createCommand";
import { createQuickAddE2EHarness } from "./e2eVault";

// Obsidian updates a plugin by unloading it and loading the next version in the
// same window, so anything one load leaves behind adds up until a restart.
const getContext = createQuickAddE2EHarness("plugin-unload");

/** What QuickAdd has in the window: its commands, listeners, timers and styles. */
interface Footprint {
	commands: string[];
	appEvents: number;
	globalListeners: string[];
	intervals: number;
	styles: string[];
	settingTabs: number;
}

const LOAD_AND_UNLOAD = `(async () => {
	const id = "quickadd";
	const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const targets = new Map([[window, "window"], [document, "document"], [document.body, "body"]]);
	const { addEventListener, removeEventListener } = EventTarget.prototype;
	const { setInterval, clearInterval } = window;
	const fromQuickAdd = () => new Error().stack.includes("plugin:quickadd");
	const listeners = [], intervals = new Set();
	const capture = (options) => options === true || !!options?.capture;
	EventTarget.prototype.addEventListener = function (type, listener, options) {
		if (targets.has(this) && listener && !options?.once && fromQuickAdd()) {
			const entry = { target: this, type, listener, capture: capture(options) };
			listeners.push(entry);
			options?.signal?.addEventListener("abort", () => listeners.splice(listeners.indexOf(entry), 1));
		}
		return addEventListener.call(this, type, listener, options);
	};
	EventTarget.prototype.removeEventListener = function (type, listener, options) {
		const index = listeners.findIndex((entry) => entry.target === this && entry.type === type
			&& entry.listener === listener && entry.capture === capture(options));
		if (index !== -1) listeners.splice(index, 1);
		return removeEventListener.call(this, type, listener, options);
	};
	window.setInterval = (...args) => { const timer = setInterval(...args); if (fromQuickAdd()) intervals.add(timer); return timer; };
	window.clearInterval = (timer) => { intervals.delete(timer); return clearInterval(timer); };
	const count = (emitter) => Object.values(emitter._).reduce((total, handlers) => total + handlers.length, 0);
	const footprint = () => ({
		commands: Object.keys(app.commands.commands).filter((command) => command.startsWith(id + ":")).sort(),
		appEvents: count(app.workspace) + count(app.vault) + count(app.metadataCache),
		globalListeners: listeners.map(({ target, type }) => targets.get(target) + ":" + type),
		intervals: intervals.size,
		// All but MathJax's, which Obsidian adds the first time a note shows math.
		styles: [...document.head.querySelectorAll('style[id]:not([id^="MJX-"])')].map((style) => style.id),
		settingTabs: app.setting.pluginTabs.filter((tab) => tab.id === id).length,
	});
	try {
		await app.plugins.disablePlugin(id);
		await wait(200);
		const before = footprint(), loaded = [], unloaded = [];
		for (let cycle = 0; cycle < 3; cycle++) {
			await app.plugins.enablePlugin(id);
			app.setting.open();
			app.setting.openTabById(id);
			await wait(400);
			loaded.push(footprint());
			app.setting.close();
			await app.plugins.disablePlugin(id);
			await wait(200);
			unloaded.push(footprint());
		}
		return { before, loaded, unloaded };
	} finally {
		Object.assign(EventTarget.prototype, { addEventListener, removeEventListener });
		Object.assign(window, { setInterval, clearInterval });
		await app.plugins.enablePlugin(id);
	}
})()`;

it("leaves nothing behind when it unloads, however often it is loaded", async () => {
	const { obsidian, plugin } = getContext();
	const inbox = createCaptureChoice("Inbox");
	const tidy = createMacroChoice("Tidy up");
	tidy.macro.commands = [createWaitCommand(1)];
	const folder = createMultiChoice("Daily", [inbox]);
	for (const choice of [inbox, tidy, folder]) choice.command = true;
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [folder, tidy];
	});
	await plugin.reload({ waitUntilReady: true });
	await obsidian.exec("dev:errors", { clear: true });

	const { before, loaded, unloaded } = await obsidian.dev.evalJsonAsync<{
		before: Footprint;
		loaded: Footprint[];
		unloaded: Footprint[];
	}>(LOAD_AND_UNLOAD);

	// The probes see QuickAdd while it is loaded, or the checks below prove nothing.
	expect(loaded[0].commands).toEqual(expect.arrayContaining([inbox, tidy, folder].map(({ id }) => `quickadd:choice:${id}`)));
	expect(loaded[0].globalListeners.length).toBeGreaterThan(0);
	expect(loaded[0].intervals).toBeGreaterThan(0);
	expect(loaded[0].styles.length).toBeGreaterThan(0);
	expect(loaded[0].appEvents).toBeGreaterThan(before.appEvents);

	expect(before).toMatchObject({ commands: [], globalListeners: [], intervals: 0, styles: [], settingTabs: 0 });
	expect(unloaded).toEqual([before, before, before]);
	expect(loaded[2].commands).toEqual(loaded[0].commands);
	expect((await obsidian.execText("dev:errors")).trim()).toBe("No errors captured.");
});
