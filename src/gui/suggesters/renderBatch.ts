/**
 * Long lists keep every match but build their rows a batch at a time: the next
 * batch is added when the user scrolls or steps to the end of the last one.
 */
export const RENDER_BATCH_SIZE = 100;

/** Whether less than one screenful is left below what `scroller` shows. */
export function isNearScrollEnd(scroller: HTMLElement): boolean {
	return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= scroller.clientHeight;
}
