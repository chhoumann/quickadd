import type { App, ISuggestOwner } from "obsidian";
import { debounce, Scope, type Debouncer } from "obsidian";
import { log } from "src/logger/logManager";
import { createOwnedElement, getOwnerDocument, getOwnerWindow } from "src/utils/activeWindow";
import { isNearScrollEnd, RENDER_BATCH_SIZE } from "./renderBatch";
import { renderExactHighlight } from "./utils";

const wrapAround = (value: number, size: number): number => {
	return ((value % size) + size) % size;
};

const LIST_GAP_PX = 4;
// The narrowest the list gets beside a narrow input, such as the Macro builder's
// script field on a phone, so a name wraps between words, not between letters.
const MIN_LIST_WIDTH_PX = 300;

// In a prompt, the list stays below its input while this much room is left
// there, about three of the note picker's two-line rows. Above the input it
// would cover the form's title and the answers already given.
const MIN_PROMPT_ROOM_BELOW_PX = 150;

/**
 * Where the room below the input ends in a prompt: a gap above its action bar
 * (`.qa-prompt-actions`: Submit, Cancel, Peek, or the multi-select's
 * `.qa-multi-actions`) when the bar is below the input.
 * QuickAdd prompts end in that bar (pinned to the bottom of the one-page
 * form), and the list is layered above the modal, so a list that reaches the
 * bar takes the click aimed at Submit. A script's preview (`.qa-prompt-preview`)
 * ends the room too: it shows what the highlighted text will do. In a form, the
 * previews below belong to other fields, and the list covers them like the fields.
 */
function promptLimitBelow(inputEl: HTMLElement, fieldBottom: number): number {
	const actions = ".qa-prompt-actions, .qa-multi-actions";
	const ends = inputEl.closest(".onePageInputModal") ? actions : `.qa-prompt-preview, ${actions}`;
	const tops = Array.from(inputEl.closest(".modal")?.querySelectorAll(ends) ?? [], (el) => el.getBoundingClientRect())
		.filter((rect) => rect.height > 0 && rect.top >= fieldBottom)
		.map((rect) => rect.top - LIST_GAP_PX);
	return Math.min(...tops, Infinity);
}

/**
 * The top and bottom edge that a list from `left` to `right` opens against. In a
 * one-page form they take in the field's own label and preview where the list
 * would reach them, so it never covers what it fills in or what that will do.
 */
function fieldEdges(inputEl: HTMLElement, input: DOMRect, left: number, right: number): { top: number; bottom: number } {
	const row = inputEl.closest(".onePageInputModal .setting-item");
	const parts = Array.from(row?.querySelectorAll(".setting-item-name, .qa-prompt-preview") ?? [], (el) => el.getBoundingClientRect())
		.filter((rect) => rect.height > 0 && rect.left < right && rect.right > left);
	return {
		top: Math.min(input.top, ...parts.map((rect) => rect.top)),
		bottom: Math.max(input.bottom, ...parts.map((rect) => rect.bottom)),
	};
}

/**
 * Place the list against its field (`fieldEdges`), exactly as wide as the
 * input (also past the 500px cap Obsidian puts on `.suggestion-container`; the
 * text prompt's input is wider), but at least `MIN_LIST_WIDTH_PX` or the
 * viewport's width. It opens below the field, and on the roomier side when it
 * doesn't fit there, shortened if needed. In a prompt it stays below,
 * shortened, while `MIN_PROMPT_ROOM_BELOW_PX` of room is left. The room below
 * ends at the bottom of the visible viewport, the on-screen keyboard on a
 * phone, or `promptLimitBelow`. Horizontally it stays inside the viewport.
 */
function placeList(inputEl: HTMLElement, listEl: HTMLElement): void {
	const input = inputEl.getBoundingClientRect();
	const doc = inputEl.ownerDocument;
	const viewport = doc.defaultView?.visualViewport ?? {
		offsetLeft: 0,
		offsetTop: 0,
		width: doc.documentElement.clientWidth,
		height: doc.documentElement.clientHeight,
	};
	const width = Math.max(input.width, Math.min(MIN_LIST_WIDTH_PX, viewport.width));
	const left = Math.max(
		viewport.offsetLeft,
		Math.min(input.left, viewport.offsetLeft + viewport.width - width),
	);
	const field = fieldEdges(inputEl, input, left, left + width);
	// Measured at 0,0, the list's rect is its containing block's origin, so the
	// viewport positions below hold whatever element it is positioned against.
	listEl.setCssStyles({ maxHeight: "", width: `${width}px`, left: "", top: "" });
	const origin = listEl.getBoundingClientRect();

	// On a phone the on-screen keyboard covers the bottom of the screen without
	// always shrinking the visual viewport (Android leaves it full height).
	// Obsidian lays its own UI out above `100vh - var(--keyboard-height)`.
	const keyboardHeight =
		parseFloat(getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) || 0;
	const promptLimit = promptLimitBelow(inputEl, field.bottom);
	const visibleBottom = Math.min(
		viewport.offsetTop + viewport.height,
		doc.documentElement.clientHeight - keyboardHeight,
		promptLimit,
	);
	// The top of a phone's screen is the status bar. On a phone, a settings page
	// scrolls under the settings header, which holds the back and close buttons.
	const safeAreaTop =
		parseFloat(getComputedStyle(doc.body).getPropertyValue("--safe-area-inset-top")) || 0;
	const settingsHeader = inputEl.closest(".modal.mod-settings")?.querySelector(".modal-header");
	const visibleTop = Math.max(
		viewport.offsetTop + safeAreaTop,
		settingsHeader?.getBoundingClientRect().bottom ?? 0,
	);

	const roomBelow = visibleBottom - field.bottom - LIST_GAP_PX;
	const roomAbove = field.top - LIST_GAP_PX - visibleTop;
	const enoughBelow = Math.min(
		origin.height,
		promptLimit < Infinity ? MIN_PROMPT_ROOM_BELOW_PX : Infinity,
	);
	const placeAbove = roomBelow < enoughBelow && roomAbove > roomBelow;
	const height = Math.min(origin.height, placeAbove ? roomAbove : roomBelow);
	const top = placeAbove ? field.top - LIST_GAP_PX - height : field.bottom + LIST_GAP_PX;
	listEl.setCssStyles({
		maxHeight: height < origin.height ? `${height}px` : "",
		left: `${left - origin.left}px`,
		top: `${top - origin.top}px`,
	});
}

/**
 * Lets a path in a plain row wrap after its slashes, since `/` is not a line
 * break opportunity. `<wbr>` leaves the text unchanged. Structured rows keep
 * their own wrapping.
 */
function allowBreaksAfterSlashes(row: HTMLElement): void {
	const texts = Array.from(row.childNodes)
		.flatMap((node) => (node.nodeName === "MARK" ? Array.from(node.childNodes) : [node]))
		.filter((node): node is Text =>
			node.nodeType === Node.TEXT_NODE && Boolean(node.nodeValue?.includes("/")),
		);
	for (const text of texts) {
		// Each slash ends a part. No lookbehind: iOS before 16.4 can't parse one,
		// and a regex it can't parse stops QuickAdd from loading at all.
		const parts = (text.nodeValue ?? "").match(/[^/]*\/|[^/]+$/g) ?? [];
		text.replaceWith(
			...parts.flatMap((part) =>
				part.endsWith("/") ? [part, createOwnedElement(row, "wbr")] : [part],
			),
		);
	}
}

let textInputSuggestSeq = 0;

type CompletionInputEvent = Event & {
	fromCompletion?: boolean;
	keepOpen?: boolean;
};

class Suggest<T> {
	private owner: ISuggestOwner<T>;
	private values: T[] = [];
	/** Rows built so far, for the first of the values. See RENDER_BATCH_SIZE. */
	private suggestions: HTMLDivElement[] = [];
	private selectedItem: number;
	private containerEl: HTMLElement;
	private isOpen = false;
	private clickListener: (event: MouseEvent) => void;
	private mousemoveListener: (event: MouseEvent) => void;
	private optionIdPrefix: string;
	private onActiveOptionChange: (optionId: string | null) => void;

	constructor(
		owner: ISuggestOwner<T>,
		containerEl: HTMLElement,
		scope: Scope,
		optionIdPrefix: string,
		onActiveOptionChange: (optionId: string | null) => void,
	) {
		this.owner = owner;
		this.containerEl = containerEl;
		this.optionIdPrefix = optionIdPrefix;
		this.onActiveOptionChange = onActiveOptionChange;

		this.clickListener = (event: MouseEvent) => {
			const item = this.findSuggestionItem(event.target);
			if (item) this.onSuggestionClick(event, item);
		};
		this.mousemoveListener = (event: MouseEvent) => {
			const item = this.findSuggestionItem(event.target);
			if (item) this.onSuggestionMouseover(event, item);
		};
		containerEl.addEventListener("click", this.clickListener);
		containerEl.addEventListener("mousemove", this.mousemoveListener);

		const navigation: Record<string, () => number> = {
			ArrowUp: () => this.selectedItem - 1,
			ArrowDown: () => this.selectedItem + 1,
			PageUp: () => Math.max(0, this.selectedItem - 5),
			PageDown: () => Math.min(this.values.length - 1, this.selectedItem + 5),
		};
		for (const [key, nextIndex] of Object.entries(navigation)) {
			scope.register([], key, (event) => {
				if (!event.isComposing && this.isOpen) {
					this.setSelectedItem(nextIndex(), true);
					return false;
				}
			});
		}
	}

	private findSuggestionItem(target: EventTarget | null): HTMLDivElement | null {
		const ownerWindow = this.containerEl.ownerDocument.defaultView;
		if (!ownerWindow || !(target instanceof ownerWindow.Element)) {
			return null;
		}
		const item = target.closest<HTMLDivElement>(".suggestion-item");
		return item && this.containerEl.contains(item) ? item : null;
	}

	onSuggestionClick(event: MouseEvent, el: HTMLDivElement): void {
		event.preventDefault();

		const item = this.suggestions.indexOf(el);
		this.setSelectedItem(item, false);
		this.useSelectedItem(event);
	}

	onSuggestionMouseover(_event: MouseEvent, el: HTMLDivElement): void {
		const item = this.suggestions.indexOf(el);
		this.setSelectedItem(item, false);
	}

	setSuggestions(values: T[]) {
		this.containerEl.replaceChildren();
		this.values = values;
		this.suggestions = [];
		this.renderNextBatch();
		if (values.length === 0) {
			this.isOpen = false;
			this.onActiveOptionChange(null);
			return;
		}
		this.setSelectedItem(0, false);
		this.isOpen = true;
	}

	/** Builds more rows once the list is scrolled near the end of those it has. */
	onScroll(scroller: HTMLElement): void {
		if (isNearScrollEnd(scroller)) this.renderNextBatch();
	}

	private renderNextBatch(): void {
		const start = this.suggestions.length;
		this.values.slice(start, start + RENDER_BATCH_SIZE).forEach((value, offset) => {
			const suggestionEl = this.containerEl.createDiv({ cls: "suggestion-item" });
			suggestionEl.setAttribute("role", "option");
			suggestionEl.setAttribute("aria-selected", "false");
			suggestionEl.setAttribute("id", `${this.optionIdPrefix}-option-${start + offset}`);

			this.owner.renderSuggestion(value, suggestionEl);
			allowBreaksAfterSlashes(suggestionEl);
			this.suggestions.push(suggestionEl);
		});
	}

	useSelectedItem(event: MouseEvent | KeyboardEvent) {
		const currentValue = this.values[this.selectedItem];
		if (currentValue) {
			this.owner.selectSuggestion(currentValue, event);
		}
	}

	setSelectedItem(selectedIndex: number, scrollIntoView: boolean) {
		if (!this.suggestions.length) return;

		const normalizedIndex = wrapAround(selectedIndex, this.values.length);
		// Stepping past the last row, or back over the first, builds up to the target.
		while (this.suggestions.length <= normalizedIndex) this.renderNextBatch();
		const prevSelectedSuggestion = this.suggestions[this.selectedItem];
		const selectedSuggestion = this.suggestions[normalizedIndex];

		prevSelectedSuggestion?.classList.remove("is-selected");
		selectedSuggestion?.classList.add("is-selected");

		prevSelectedSuggestion?.setAttribute("aria-selected", "false");
		selectedSuggestion?.setAttribute("aria-selected", "true");
		this.onActiveOptionChange(selectedSuggestion?.id ?? null);

		this.selectedItem = normalizedIndex;

		if (scrollIntoView) {
			selectedSuggestion.scrollIntoView(false);
		}
	}

	close() {
		this.isOpen = false;
		this.onActiveOptionChange(null);
	}

	getIsOpen(): boolean {
		return this.isOpen;
	}
}

declare module "obsidian" {
	interface App {
		dom: {
			appContainerEl: HTMLElement;
		};
		keymap: {
			pushScope(scope: Scope): void;
			popScope(scope: Scope): void;
		};
	}
}

// Instance reuse to prevent duplicate popups. We allow one instance *per class* per input element so
// different suggesters (e.g., file + format) can coexist, while still preventing duplicates of the same type.
const instanceMap = new WeakMap<
	HTMLInputElement | HTMLTextAreaElement,
	Map<string, TextInputSuggest<unknown>>
>();

export abstract class TextInputSuggest<T> implements ISuggestOwner<T> {
	protected app: App;
	protected inputEl: HTMLInputElement | HTMLTextAreaElement;

	private scope: Scope;
	private suggestEl: HTMLElement;
	private suggest: Suggest<T>;
	private listboxId: string;
	private currentRequestId = 0;
	private isOpen = false;
	private destroyed = false;
	private currentQuery = "";
	// The input text the shown list was built for.
	private listQuery: string | null = null;

	private globalClickListener: (event: MouseEvent) => void;
	private globalWheelListener: (event: WheelEvent) => void;
	private globalScrollListener: (event: Event) => void;
	private globalResizeListener: () => void;
	private globalKeyboardListener: () => void;
	private globalBlurListener: () => void;
	private inputBlurListener: () => void;

	protected debouncedOnInputChanged: Debouncer<[event?: Event], Promise<void>>;
	private inputEventListener: (event: Event) => void;
	private focusEventListener: () => void;

	protected renderMatch: (el: HTMLElement, text: string, query: string) => void =
		renderExactHighlight;

	constructor(app: App, inputEl: HTMLInputElement | HTMLTextAreaElement, parentScope?: Scope) {
		const classKey = this.constructor.name;
		let byClass = instanceMap.get(inputEl);
		if (!byClass) {
			byClass = new Map();
			instanceMap.set(inputEl, byClass);
		}

		const existingOfSameClass = byClass.get(classKey);
		if (existingOfSameClass) {
			existingOfSameClass.destroy();
		}

		// destroy() above may delete this input's per-input map, detaching
		// `byClass`. Re-attach so this instance stays discoverable for dedup.
		instanceMap.set(inputEl, byClass);
		byClass.set(classKey, this);

		this.app = app;
		this.inputEl = inputEl;
		this.scope = new Scope(parentScope);

		this.suggestEl = this.inputEl.ownerDocument.win.createDiv();
		this.suggestEl.classList.add("suggestion-container", "qa-text-input-suggest");
		const suggestion = this.suggestEl.createDiv({ cls: "suggestion" });

		this.listboxId = `qa-suggest-listbox-${++textInputSuggestSeq}`;
		suggestion.id = this.listboxId;
		suggestion.setAttribute("role", "listbox");
		suggestion.setAttribute("aria-label", "Suggestions");

		this.suggest = new Suggest(
			this,
			suggestion,
			this.scope,
			this.listboxId,
			(optionId) => this.setActiveDescendant(optionId),
		);

		// False keeps the key from the page. There, Escape in a textarea focuses the
		// open note; the prompt takes the focus back, which opens the list again.
		this.scope.register([], "Escape", () => {
			// A keystroke just before may still be waiting to refresh the list.
			this.debouncedOnInputChanged.cancel();
			this.close();
			return false;
		});
		this.acceptOn("Enter");

		this.debouncedOnInputChanged = debounce(this.onInputChanged.bind(this), 50);
		
		this.inputEventListener = (event: Event) => {
			const completion = event as CompletionInputEvent;
			if (completion.fromCompletion && completion.keepOpen) {
				this.listQuery = null;
				this.debouncedOnInputChanged.cancel();
				void this.onInputChanged(completion);
				return;
			}
			this.debouncedOnInputChanged(event);
		};
		this.focusEventListener = () => this.debouncedOnInputChanged();
		this.inputBlurListener = this.close.bind(this);

		this.inputEl.addEventListener("input", this.inputEventListener);
		this.inputEl.addEventListener("focus", this.focusEventListener);
		this.inputEl.addEventListener("blur", this.inputBlurListener);

		this.inputEl.setAttribute("role", "combobox");
		this.inputEl.setAttribute("aria-autocomplete", "list");
		this.inputEl.setAttribute("aria-expanded", "false");
		this.inputEl.setAttribute("aria-controls", this.listboxId);
		this.inputEl.setAttribute("aria-haspopup", "listbox");

		this.suggestEl.addEventListener("mousedown", (event: MouseEvent) => {
			event.preventDefault();
		});

		this.globalClickListener = this.onGlobalClick.bind(this);
		this.globalWheelListener = this.onGlobalWheel.bind(this);
		// Keep the list on its input when a scroll moves the input (a scrolled
		// form); scrolling the list itself moves nothing, but can reach its end.
		this.globalScrollListener = (event: Event) => {
			const target = event.target as Node;
			if (this.suggestEl.contains(target)) this.suggest.onScroll(target as HTMLElement);
			else this.reposition();
		};
		this.globalResizeListener = this.close.bind(this);
		// A list opened as its field took focus was placed before the keyboard
		// came up; the keyboard does not always resize or scroll anything.
		this.globalKeyboardListener = this.reposition.bind(this);
		this.globalBlurListener = this.close.bind(this);
	}

	/** Makes `key` pick the highlighted suggestion while the list is open. */
	protected acceptOn(key: "Enter" | "Tab"): void {
		this.scope.register([], key, (event) => {
			if (event.isComposing || !this.suggest.getIsOpen()) return;
			void this.useSelectedItem(event);
			return false;
		});
	}

	private onGlobalClick(event: MouseEvent): void {
		if (!this.isOpen) return;

		const target = event.target as Node;
		if (!this.suggestEl.contains(target) && !this.inputEl.contains(target)) {
			this.close();
		}
	}

	private onGlobalWheel(event: WheelEvent): void {
		if (!this.isOpen) return;

		const target = event.target as Node;
		if (!this.suggestEl.contains(target)) {
			this.close();
		}
	}

	async onInputChanged(event?: CompletionInputEvent): Promise<void> {
		// A pending debounced call can fire after destroy() removed the input
		// listeners; bail so a destroyed instance never re-opens.
		if (this.destroyed || this.inputEl.closest("[hidden]")) return;
		// The handler is debounced, so focus may have moved on since the focus or
		// input event fired; a popup must never open under an unfocused input.
		if (this.inputEl.ownerDocument.activeElement !== this.inputEl) return;
		const keepOpen = Boolean(event?.fromCompletion && event.keepOpen);
		if (event?.fromCompletion && !keepOpen) return;

		const inputStr = this.inputEl.value;
		const requestId = ++this.currentRequestId;
		this.currentQuery = inputStr;
		try {
			const suggestions = await this.getSuggestions(inputStr);
			if (requestId !== this.currentRequestId) return;
			if (!suggestions?.length) {
				if (keepOpen || this.isOpen) this.close();
				return;
			}
			this.suggest.setSuggestions(suggestions);
			this.listQuery = inputStr;
			if (keepOpen && this.isOpen) {
				// A multi-select pick refreshes the open list in place, but the list's
				// height and the input's position (a new chip row) can both change.
				this.reposition();
			} else {
				this.open(this.app.dom.appContainerEl, this.inputEl);
			}
		} catch (error) {
			log.logError(error as Error);
			if (!keepOpen) this.close();
		}
	}

	/**
	 * Enter picks from the list, but the list follows the text a debounce
	 * later, or later still when the suggestions load. A fast typist's Enter can
	 * land in between: build the list for the text first, so Enter never picks a
	 * row the text no longer matches.
	 */
	private async useSelectedItem(event: KeyboardEvent): Promise<void> {
		if (this.inputEl.value !== this.listQuery) {
			this.debouncedOnInputChanged.cancel();
			await this.onInputChanged();
			if (this.inputEl.value !== this.listQuery || !this.suggest.getIsOpen()) return;
		}
		this.suggest.useSelectedItem(event);
	}

	open(container: HTMLElement, inputEl: HTMLElement): void {
		// An async getSuggestions() may resolve after destroy() and reach open();
		// refuse to re-open a destroyed instance (would spawn an orphaned popup).
		if (this.destroyed || inputEl.closest("[hidden]")) return;
		// open() also runs on every keystroke while the list is open, to refresh
		// it (onInputChanged). The scope and global listeners are added once,
		// when the list opens, and removed together in close().
		const opening = !this.isOpen;
		if (opening) {
			this.app.keymap.pushScope(this.scope);
		}
		this.isOpen = true;
		this.inputEl.setAttribute("aria-expanded", "true");
		this.inputEl.setAttribute("aria-controls", this.listboxId);

		const inputDocument = getOwnerDocument(inputEl);
		const containerDocument = getOwnerDocument(container);
		const ownerCompatibleContainer =
			containerDocument === inputDocument ? container : inputDocument.body;
		ownerCompatibleContainer.appendChild(this.suggestEl);
		this.reposition();
		if (!opening) return;

		const activeWindow = getOwnerWindow(inputEl);
		inputDocument.addEventListener("pointerdown", this.globalClickListener, true);
		inputDocument.addEventListener("wheel", this.globalWheelListener, true);
		inputDocument.addEventListener("scroll", this.globalScrollListener, true);
		activeWindow.addEventListener("resize", this.globalResizeListener);
		activeWindow.addEventListener("keyboardDidShow", this.globalKeyboardListener);
		activeWindow.addEventListener("blur", this.globalBlurListener);
	}

	/**
	 * Re-place the open list after its contents or its input moved. The side
	 * is re-decided each time because the list's height changes as the user
	 * types.
	 */
	reposition(): void {
		if (this.isOpen) placeList(this.inputEl, this.suggestEl);
	}

	close(): void {
		this.currentRequestId++;
		if (!this.isOpen) return;

		this.app.keymap.popScope(this.scope);
		this.isOpen = false;
		if (this.ownsInput()) this.inputEl.setAttribute("aria-expanded", "false");

		this.suggest.close();
		this.suggest.setSuggestions([]);

		this.suggestEl.remove();

		const activeDocument = getOwnerDocument(this.inputEl);
		const activeWindow = getOwnerWindow(this.inputEl);
		activeDocument.removeEventListener("pointerdown", this.globalClickListener, true);
		activeDocument.removeEventListener("wheel", this.globalWheelListener, true);
		activeDocument.removeEventListener("scroll", this.globalScrollListener, true);
		activeWindow.removeEventListener("resize", this.globalResizeListener);
		activeWindow.removeEventListener("keyboardDidShow", this.globalKeyboardListener);
		activeWindow.removeEventListener("blur", this.globalBlurListener);

		// Stays registered in instanceMap: close() only hides the list, and the
		// input listeners can still re-open it. Deregistration belongs to destroy().
	}

	destroy(): void {
		// Mark dead first so any in-flight async getSuggestions() or pending
		// debounced onInputChanged() that resolves after this point can't re-open.
		this.destroyed = true;
		this.close();
		this.inputEl.removeEventListener("input", this.inputEventListener);
		this.inputEl.removeEventListener("focus", this.focusEventListener);
		this.inputEl.removeEventListener("blur", this.inputBlurListener);

		const classKey = this.constructor.name;
		const byClass = instanceMap.get(this.inputEl);
		if (byClass) {
			byClass.delete(classKey);
			if (byClass.size === 0) {
				instanceMap.delete(this.inputEl);
			}
		}
	}

	private setActiveDescendant(optionId: string | null): void {
		if (optionId) {
			this.inputEl.setAttribute("aria-activedescendant", optionId);
			return;
		}
		if (this.ownsInput()) this.inputEl.removeAttribute("aria-activedescendant");
	}

	/** False once another list on the input has opened: its state is not this one's to clear. */
	private ownsInput(): boolean {
		return this.inputEl.getAttribute("aria-controls") === this.listboxId;
	}

	protected isPopupOpen(): boolean {
		return this.isOpen;
	}

	public refresh(): void {
		if (!this.isOpen || this.destroyed) return;
		this.listQuery = null;
		this.debouncedOnInputChanged.cancel();
		void this.onInputChanged(
			Object.assign(new Event("input"), { fromCompletion: true, keepOpen: true }),
		);
	}



	abstract getSuggestions(inputStr: string): T[] | Promise<T[]>;
	abstract renderSuggestion(item: T, el: HTMLElement): void;
	abstract selectSuggestion(item: T, event: MouseEvent | KeyboardEvent): void;
}
