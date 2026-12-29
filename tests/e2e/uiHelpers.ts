import { expect } from "vitest";
import type { ObsidianClient } from "obsidian-e2e";

export const POLL_OPTS = { timeout: 10_000, interval: 200 };

const UNSAFE_IN_CODE: Record<string, string> = {
	"<": "\\u003C",
	">": "\\u003E",
	"/": "\\u002F",
	"\\": "\\\\",
	"\b": "\\b",
	"\f": "\\f",
	"\n": "\\n",
	"\r": "\\r",
	"\t": "\\t",
	"\0": "\\0",
	"\u2028": "\\u2028",
	"\u2029": "\\u2029",
};

/** A JavaScript literal for `value`, safe to splice into code run by `eval` (CodeQL js/bad-code-sanitization). */
export function jsLiteral(value: unknown): string {
	return JSON.stringify(value).replace(/[<>\b\f\n\r\t\0\u2028\u2029]/g, (char) => UNSAFE_IN_CODE[char]);
}

/**
 * Page code that sets vault option `key` in memory only. `app.vault.setConfig`
 * also writes app.json, and under load Obsidian reads that write back after a
 * spec restores the option, leaving it changed for every later spec (#2207).
 */
export function setVaultConfig(key: string, value: unknown): string {
	return `void (app.vault.config[${jsLiteral(key)}] = ${jsLiteral(value)})`;
}

export async function waitForElement(obsidian: ObsidianClient, selector: string) {
	await expect.poll(() => obsidian.dev.evalJson<boolean>(
		`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`,
	), POLL_OPTS).toBe(true);
}

/**
 * Shows the calendar of the date field inside `scope`. The calendar button in a
 * date field hides it for every later date prompt, so a vault may start hidden.
 */
export async function showCalendar(obsidian: ObsidianClient, scope: string) {
	await waitForElement(obsidian, `${scope} .qa-date-field__calendar`);
	await obsidian.dev.evalJson(
		`document.querySelector(${jsLiteral(`${scope} .qa-date-field__calendar:not(.is-shown)`)})?.click() ?? true`,
	);
	await waitForElement(obsidian, `${scope} .qa-date-picker`);
}

/**
 * Page source for `describe(element)`, a short label such as
 * `button.mod-cta "Submit"`, for failure messages that name what is on top or
 * what has focus.
 */
export const DESCRIBE_ELEMENT = `const describe = (el) => {
	if (!el) return "nothing";
	const classes = Array.from(el.classList).slice(0, 2).map((name) => "." + name).join("");
	const text = (el.getAttribute("aria-label") || el.placeholder || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 60);
	return el.tagName.toLowerCase() + classes + (text ? " " + JSON.stringify(text) : "");
};`;

const INPUT_TARGET = `(() => {
	${DESCRIBE_ELEMENT}
	return [
		"focus: " + describe(document.activeElement),
		document.hasFocus() ? "" : "document not focused",
		activeWindow === window ? "" : "activeWindow is another window",
		"modals: " + document.querySelectorAll(".modal-container").length,
	].filter(Boolean).join(", ");
})()`;

// Where each native input of the running test went, printed if it fails. See
// tests/e2e/setup.ts.
const inputLog: string[] = [];

export function takeInputLog(): string[] {
	return inputLog.splice(0);
}

/**
 * Sends native input through the Chrome DevTools Protocol. Obsidian answers a
 * failed CDP command with an "Error: ..." reply and a zero exit code, so check
 * for the JSON result rather than lose the input silently.
 */
async function sendInput(obsidian: ObsidianClient, label: string, target: string, commands: [string, object][]) {
	inputLog.push(`${label} -> ${await obsidian.dev.evalJson<string>(target)}`);
	for (const [method, params] of commands) {
		const reply = await obsidian.execText("dev:cdp", { method, params: JSON.stringify(params) });
		if (!reply.startsWith("{")) throw new Error(`dev:cdp ${method} failed: ${reply}`);
	}
}

/**
 * Renders the main window as the window in front, or stops doing so. A window
 * covered by other windows, as a test instance on macOS usually is, gets no
 * animation frames and throttled timers. An app reload turns this off.
 */
export async function setFocusEmulation(obsidian: ObsidianClient, enabled: boolean) {
	const reply = await obsidian.execText("dev:cdp", { method: "Emulation.setFocusEmulationEnabled", params: JSON.stringify({ enabled }) });
	if (!reply.startsWith("{")) throw new Error(`dev:cdp Emulation.setFocusEmulationEnabled failed: ${reply}`);
}

/**
 * Switch mobile emulation, which reloads the app, and wait for QuickAdd to be
 * back. Plugins enabled for this session only (run-e2e enables Templater that
 * way) are gone after a reload, so enable them again.
 */
async function emulateMobile(obsidian: ObsidianClient, on: boolean) {
	const enabled = await obsidian.dev.evalJson<string[]>("Object.keys(app.plugins.plugins)");
	// Obsidian saves the enabled plugins a second after a plugin is turned on
	// or off, as the harness does around every spec, and a reload drops that
	// save. A reload inside that second would come back without QuickAdd.
	await obsidian.dev.evalJsonAsync("app.plugins.saveConfig().then(() => true)");
	await obsidian.execText("dev:mobile", on ? { on: true } : { off: true });
	await obsidian.waitFor(() => obsidian.dev.evalJson<boolean>(
		`document.body.classList.contains("is-mobile") === ${on} && Boolean(app.plugins.plugins.quickadd?.api)`,
	).catch(() => false), { message: `mobile emulation ${on ? "on" : "off"}`, timeoutMs: 30_000, intervalMs: 500 });
	await obsidian.dev.evalJsonAsync(`(async () => {
		for (const id of ${jsLiteral(enabled)}) {
			if (!app.plugins.plugins[id]) await app.plugins.enablePlugin(id);
		}
		return true;
	})()`);
}

/** Turns the app into a 390px wide phone. It reloads, so switch once per file or group. Returns the way back. */
export async function emulatePhone(obsidian: ObsidianClient): Promise<() => Promise<void>> {
	const [width, height] = await obsidian.dev.evalJson<number[]>("electronWindow.getSize()");
	await emulateMobile(obsidian, true);
	await obsidian.dev.evalJson("electronWindow.setMinimumSize(200, 200), electronWindow.setSize(390, 844), true");
	await obsidian.waitFor(() => obsidian.dev.evalJson<boolean>(
		'innerWidth === 390 && document.body.classList.contains("is-phone")',
	), { message: "a 390px phone window", timeoutMs: 10_000 });
	return async () => {
		await obsidian.dev.evalJson(`electronWindow.setSize(${width}, ${height}), true`);
		await emulateMobile(obsidian, false);
	};
}

/** Inserts text at the focused element, the way an IME commits it. */
export async function insertText(obsidian: ObsidianClient, text: string) {
	await sendInput(obsidian, `insertText ${JSON.stringify(text)}`, INPUT_TARGET, [["Input.insertText", { text }]]);
}

export async function typeInto(obsidian: ObsidianClient, selector: string, text: string) {
	expect(await obsidian.dev.evalJson<boolean>(`(() => {
		const input = document.querySelector(${JSON.stringify(selector)});
		if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return false;
		input.focus();
		input.select();
		return true;
	})()`)).toBe(true);
	await insertText(obsidian, text);
}

export async function pressKey(obsidian: ObsidianClient, key: "Enter" | "Escape" | "F8" | "Backspace" | "Tab", modified = false) {
	const modifiers = modified
		? (await obsidian.dev.evalJson<string>("process.platform")) === "darwin" ? 4 : 2
		: 0;
	const event = { key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27, F8: 119, Backspace: 8, Tab: 9 }[key], modifiers: modifiers | (modified && key === "F8" ? 8 : 0) };
	// A real Enter also types "\r", which is what makes a focused button click.
	const text = key === "Enter" && !modified ? { text: "\r" } : {};
	await sendInput(obsidian, `press ${modified ? "Mod+" : ""}${key}`, INPUT_TARGET, [
		["Input.dispatchKeyEvent", { type: "keyDown", ...event, ...text }],
		["Input.dispatchKeyEvent", { type: "keyUp", ...event }],
	]);
}

/**
 * A real left click at viewport coordinates. Unlike `element.click()`, it goes
 * through the browser's hit testing, so whatever is layered on top at that
 * point receives it.
 */
export async function clickAt(obsidian: ObsidianClient, x: number, y: number) {
	const target = `(() => { ${DESCRIBE_ELEMENT} return "on top: " + describe(document.elementFromPoint(${x}, ${y})); })()`;
	await sendInput(obsidian, `click (${Math.round(x)}, ${Math.round(y)})`, target, [
		["Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }],
		["Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }],
	]);
}

/** A real tap at viewport coordinates, for mobile emulation. */
export async function tapAt(obsidian: ObsidianClient, x: number, y: number) {
	await sendInput(obsidian, `tap (${Math.round(x)}, ${Math.round(y)})`, INPUT_TARGET, [
		["Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }],
		["Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }],
	]);
}

/** One step of a real mouse drag. `pressed` is whether the left button is down after it. */
export async function dragMouse(obsidian: ObsidianClient, type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, y: number, pressed: boolean) {
	const button = pressed || type === "mouseReleased" ? "left" : "none";
	await sendInput(obsidian, `${type} (${x}, ${y})`, INPUT_TARGET, [
		["Input.dispatchMouseEvent", { type, x, y, button, buttons: pressed ? 1 : 0, clickCount: 1 }],
	]);
}

export async function expectNoPrompt(obsidian: ObsidianClient) {
	await expect.poll(() => obsidian.dev.evalJson<boolean>(
		'Boolean(document.querySelector(".modal-container, .prompt"))',
	), POLL_OPTS).toBe(false);
}

/** Escapes out of every open modal or prompt, so a failed spec cannot block the next one. */
export async function closeOpenPrompts(obsidian: ObsidianClient) {
	for (let remaining = 10; remaining > 0; remaining--) {
		if (!await obsidian.dev.evalJson<boolean>('Boolean(document.querySelector(".modal-container, .prompt"))')) break;
		await pressKey(obsidian, "Escape");
	}
	await expectNoPrompt(obsidian);
}

/**
 * The middle of the visible element matching `selector`, once it is still, no
 * animation moves it, and it is what a click there hits: a settings page
 * slides in when it opens or is returned to, and a phone menu slides up from
 * below the screen. Under load an animation can stall between two samples, so
 * holding still alone does not mean it is done.
 */
export async function centerWhenStill(obsidian: ObsidianClient, selector: string): Promise<{ x: number; y: number }> {
	// The last two samples go into the timeout, so a failure says whether the
	// element was missing, hidden, animating, covered, or still moving.
	let previous = "";
	let last = "";
	return obsidian.waitFor(async () => {
		const sample = await obsidian.dev.evalJson<{ x: number; y: number } | string>(`(() => {
			${DESCRIBE_ELEMENT}
			const all = [...document.querySelectorAll(${jsLiteral(selector)})];
			const el = all.find((el) => el.getClientRects().length > 0);
			if (!el) return all.length > 0 ? "hidden" : "absent";
			// Scroll-driven and endless animations never finish, so they cannot be waited out.
			const moving = document.getAnimations().find((animation) =>
				animation.playState === "running" && animation.timeline instanceof DocumentTimeline
				&& animation.effect?.getComputedTiming().endTime !== Infinity
				&& animation.effect.target?.contains(el));
			if (moving) return "animating " + describe(moving.effect.target);
			el.scrollIntoView({ block: "nearest" });
			const rect = el.getBoundingClientRect();
			const x = rect.left + rect.width / 2;
			const y = rect.top + rect.height / 2;
			const hit = document.elementFromPoint(x, y);
			if (!el.contains(hit)) return "covered by " + describe(hit);
			return { x, y };
		})()`);
		const key = JSON.stringify(sample);
		const settled = typeof sample === "object" && key === last;
		previous = last;
		last = key;
		return settled ? sample : false;
	}, { message: `${selector} visible and still`, timeoutMs: 10_000, intervalMs: 100 }).catch((error: Error) => {
		error.message += ` Last samples: ${previous}, ${last}.`;
		throw error;
	});
}

/** A real click on the element matching `selector`, once it is still (centerWhenStill). */
export async function clickWhenStill(obsidian: ObsidianClient, selector: string) {
	const { x, y } = await centerWhenStill(obsidian, selector);
	await clickAt(obsidian, x, y);
}

/**
 * Leave the settings page on top with a real click on its back button, as a
 * user does. Leaving a choice builder's page saves it.
 */
export async function leaveSettingsPage(obsidian: ObsidianClient) {
	const depth = await obsidian.dev.evalJson<number>("app.setting.pageStack.length");
	await clickWhenStill(obsidian, ".setting-page-back-button");
	await expect.poll(() => obsidian.dev.evalJson<number>("app.setting.pageStack.length"), POLL_OPTS).toBe(depth - 1);
}

/**
 * The buttons of the quick-command bar on the settings page on top that stray
 * into its card's padding, as "label: side", or none.
 */
export async function quickCommandBarOverflow(obsidian: ObsidianClient): Promise<string[]> {
	return obsidian.dev.evalJson<string[]>(`(() => {
		const bar = [...document.querySelectorAll(".qa-builder-page .quickCommandContainer")]
			.filter((el) => el.getClientRects().length > 0).pop();
		const card = bar.closest(".setting-items");
		const style = getComputedStyle(card);
		const padX = parseFloat(style.getPropertyValue("--setting-items-padding-x"));
		const padY = parseFloat(style.getPropertyValue("--setting-items-padding-y"));
		const box = card.getBoundingClientRect();
		return [...bar.children].flatMap((button) => {
			const rect = button.getBoundingClientRect();
			const label = button.getAttribute("aria-label");
			return [
				rect.top < box.top + padY - 0.5 ? label + ": top" : null,
				rect.left < box.left + padX - 0.5 ? label + ": left" : null,
				rect.right > box.right - padX + 0.5 ? label + ": right" : null,
			].filter(Boolean);
		});
	})()`);
}
