import type { Plugin } from "obsidian";
import {
	isBuilderPageOpen,
	leaveBuilderPages,
	saveBuilderPages,
	saveEditedBuilderPages,
} from "../gui/ChoiceBuilder/builderPage";

/**
 * How long after the last edit an open builder writes it. Longer than the gap
 * between two keystrokes of someone typing, so a typed word is one write of
 * `data.json` and not one per letter. No longer, because the app can be gone
 * right after the edit.
 */
const BUILDER_EDIT_SAVE_DELAY_MS = 300;

/** What an edit in a builder ends with: typing, a pick, a click, a key, a drop. */
const EDIT_EVENTS = ["input", "change", "click", "keyup", "pointerup"] as const;

/**
 * Save what QuickAdd holds only in memory before the app can lose it: an open
 * choice builder's edits, which it keeps until it is left, and the pending
 * debounced settings write. `flushPendingSave` starts that write and returns
 * the settings work still running, or null when there is none.
 */
export function registerSaveOnExit(
	plugin: Plugin,
	flushPendingSave: () => Promise<void> | null,
): void {
	// Quitting closes the window without closing settings or finishing the
	// debounced write. Obsidian waits for the tasks it is handed before it quits
	// (cancelling the close, showing "Saving...", closing again), so hand it a
	// task only when there is a write to wait for. A failed write is reported
	// where it started; handed to Obsidian, it would leave the window on "Saving...".
	plugin.registerEvent(
		plugin.app.workspace.on("quit", (tasks) => {
			leaveBuilderPages(plugin.app);
			const write = flushPendingSave();
			if (write) tasks.addPromise(write.catch(() => undefined));
		}),
	);

	// A phone can kill the app once it is in the background, with no event
	// first. Save in place: the user comes back to the same page.
	const saveInPlace = () => {
		saveBuilderPages(plugin.app);
		void flushPendingSave();
	};
	plugin.registerDomEvent(document, "visibilitychange", () => {
		if (document.visibilityState === "hidden") saveInPlace();
	});
	// Opening the iOS app switcher makes the app inactive without hiding the
	// page, and the app can be force-quit from there. Obsidian reports that as
	// a blur of the window (and saves its own open notes then). A field's blur
	// does not bubble here.
	plugin.registerDomEvent(window, "blur", saveInPlace);

	// Android tells the page nothing when the app switcher opens, and kills a
	// swiped-away app before a write started on `visibilitychange` lands. So a
	// builder does not wait to be left: it writes its edits as they are made.
	let editSave: number | null = null;
	const saveEdits = () => {
		editSave = null;
		if (saveEditedBuilderPages(plugin.app)) void flushPendingSave();
	};
	for (const type of EDIT_EVENTS) {
		plugin.registerDomEvent(document, type, () => {
			if (!isBuilderPageOpen(plugin.app)) return;
			if (editSave !== null) window.clearTimeout(editSave);
			editSave = window.setTimeout(saveEdits, BUILDER_EDIT_SAVE_DELAY_MS);
		}, { capture: true });
	}
	plugin.register(() => {
		if (editSave !== null) window.clearTimeout(editSave);
	});
}
