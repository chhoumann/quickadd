import { setTooltip } from "obsidian";
import type { Attachment } from "svelte/attachments";

/**
 * Svelte attachment giving an element Obsidian's native (styled) tooltip.
 * The plain HTML `title` attribute does not render reliably inside Obsidian's
 * Electron window, so use this instead for hover hints.
 *
 *   <span {@attach tooltip("Explains the term")}>Executable</span>
 */
export function tooltip(text: string): Attachment<HTMLElement> {
	return (node) => {
		setTooltip(node, text);
		// Clear Obsidian's tooltip state when the text changes or the element unmounts.
		return () => setTooltip(node, "");
	};
}
