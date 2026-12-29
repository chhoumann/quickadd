import "obsidian";
import "svelte/elements";
import type { DndZoneAttributes } from "svelte-dnd-action";

declare module "obsidian" {
	interface Modal {
		/**
		 * Obsidian's handler for Esc in the modal's scope (not in the public API).
		 * It closes the modal unless the event's default is already prevented.
		 * Obsidian runs it from a window capture listener, before any listener on
		 * an input inside the modal.
		 */
		onEscapeKey(evt: KeyboardEvent): void;
	}
}

// svelte-dnd-action types its two events through `use:dndzone`, which an
// attachment (`fromAction(dndzone, ...)`) cannot do for its element.
declare module "svelte/elements" {
	interface DOMAttributes<T> {
		onconsider?: DndZoneAttributes<any>["onconsider"];
		onfinalize?: DndZoneAttributes<any>["onfinalize"];
	}
}

// Obsidian installs its DOM factory globals in each workspace window.
declare global {
	interface Window {
		createEl: typeof createEl;
		createDiv: typeof createDiv;
		createSpan: typeof createSpan;
		createFragment: typeof createFragment;
	}
}
