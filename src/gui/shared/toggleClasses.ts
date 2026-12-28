import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";

/**
 * Classes for an element whose class attribute QuickAdd shares: svelte-dnd-action
 * marks drop targets, and Obsidian puts `mobile-tap` on a tapped button or toggle.
 * Svelte's `class={...}` rewrites the whole attribute when its value changes,
 * which would drop them. So the attribute gets a snapshot that never changes, and
 * the attachment switches single classes from then on:
 *
 *   const classes = toggleClasses(() => ({ "is-enabled": isOn }));
 *   <div class={["checkbox-container", classes.initial]} {@attach classes.attach}>
 *
 * The snapshot is what makes the first paint right. The attachment runs after the
 * element is mounted, so on its own it would play the CSS transitions into the
 * current state. Nothing else in the element's `class` may change either.
 */
export function toggleClasses(classes: () => Record<string, boolean>): {
	initial: Record<string, boolean>;
	attach: Attachment<HTMLElement>;
} {
	return {
		initial: untrack(classes),
		attach: (node) => {
			for (const [name, on] of Object.entries(classes())) node.classList.toggle(name, on);
		},
	};
}
