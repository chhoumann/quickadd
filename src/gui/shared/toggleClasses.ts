import type { Attachment } from "svelte/attachments";

/**
 * Attachment that switches individual classes on an element whose class
 * attribute QuickAdd shares: svelte-dnd-action marks drop targets, and Obsidian
 * puts `mobile-tap` on a tapped button or toggle. Svelte's `class={...}`
 * rewrites the whole attribute when its value changes, which would drop them.
 *
 * A component's scoped styles need `:global(...)` around classes set here.
 */
export function toggleClasses(classes: Record<string, boolean>): Attachment<HTMLElement> {
	return (node) => {
		for (const [name, on] of Object.entries(classes)) node.classList.toggle(name, on);
	};
}
