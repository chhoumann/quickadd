// The fixture needs only Obsidian's setIcon for the plus button.
export function setIcon(parent: HTMLElement) {
	parent.innerHTML = '<svg viewBox="0 0 16 16"><path d="M8 1V15 M1 8H15" stroke="currentColor"/></svg>';
}
