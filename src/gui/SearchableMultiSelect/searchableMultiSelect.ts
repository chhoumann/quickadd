import { addAliasFlair } from "../suggesters/aliasFlair";
import { isNearScrollEnd, RENDER_BATCH_SIZE } from "../suggesters/renderBatch";

export interface SearchableMultiSelectItem<T> {
	/** Selection identity. Rows with the same key share selected state. */
	key: string;
	value: T;
	label: string;
	/** Extra text used for filtering without adding it to the visible label. */
	searchText?: string;
	/**
	 * Other names the item is found by (a note's aliases). A row found only by
	 * one shows that name over its label, as Obsidian's quick switcher does.
	 */
	aliases?: readonly string[];
}

interface SearchableMultiSelectOptions<T> {
	items: readonly SearchableMultiSelectItem<T>[];
	isSelected: (item: SearchableMultiSelectItem<T>) => boolean;
	onToggle: (
		item: SearchableMultiSelectItem<T>,
		selected: boolean,
	) => void;
	getSelectedCount?: () => number;
	searchPlaceholder?: string;
	emptyText?: string;
}

interface IndexedItem<T> {
	item: SearchableMultiSelectItem<T>;
	index: number;
	searchableText: string;
	searchableAliases: string[];
}

interface MatchedItem<T> extends IndexedItem<T> {
	/** The alias that matched, when the item's own text did not. */
	alias?: string;
}

interface RenderedRow<T> {
	item: SearchableMultiSelectItem<T>;
	input: HTMLInputElement;
}

let pickerId = 0;

function normalizeSearchText(value: string): string {
	return value.normalize("NFKD").toLowerCase();
}

/**
 * Reusable, DOM-only searchable checkbox list. Prompt-specific result ordering,
 * custom values, submission, and cancellation remain with the owning modal.
 */
export default class SearchableMultiSelect<T> {
	private readonly rootEl: HTMLDivElement;
	private readonly searchInputEl: HTMLInputElement;
	private readonly summaryEl: HTMLDivElement;
	private readonly listEl: HTMLDivElement;
	private readonly instanceId = ++pickerId;
	private indexedItems: IndexedItem<T>[] = [];
	/** The matches in display order; `renderedRows` holds the first of them. */
	private matches: MatchedItem<T>[] = [];
	private renderedRows: RenderedRow<T>[] = [];
	private query = "";

	constructor(
		containerEl: HTMLElement,
		private readonly options: SearchableMultiSelectOptions<T>,
	) {
		this.rootEl = containerEl.createDiv({ cls: "qa-searchable-multi-select" });
		const searchContainer = this.rootEl.createDiv({
			cls: "search-input-container qa-searchable-multi-select__search-container",
		});
		this.searchInputEl = searchContainer.createEl("input", {
			cls: "qa-searchable-multi-select__search",
			type: "search",
			placeholder: options.searchPlaceholder ?? "Search options...",
		});
		this.searchInputEl.name = `qa-multi-select-search-${this.instanceId}`;
		this.searchInputEl.setAttribute("aria-label", this.searchInputEl.placeholder);
		this.searchInputEl.setAttribute("autocomplete", "off");
		this.searchInputEl.setAttribute("spellcheck", "false");

		this.summaryEl = this.rootEl.createDiv({ cls: "qa-searchable-multi-select__summary" });
		this.summaryEl.setAttribute("aria-live", "polite");

		this.listEl = this.rootEl.createDiv({ cls: "qa-searchable-multi-select__list" });
		this.listEl.setAttribute("role", "group");
		this.listEl.setAttribute("aria-label", "Options");

		this.searchInputEl.addEventListener("input", () => {
			this.query = this.searchInputEl.value;
			this.renderList();
		});
		this.searchInputEl.addEventListener("keydown", (event) => {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				this.renderedRows[0]?.input.focus();
				return;
			}
			if (event.key === "ArrowUp") {
				event.preventDefault();
				this.focusLastOption();
			}
		});

		this.listEl.addEventListener("scroll", () => {
			if (isNearScrollEnd(this.listEl)) this.renderNextBatch();
		});

		this.setItems(options.items);
	}

	setItems(items: readonly SearchableMultiSelectItem<T>[]): void {
		this.indexedItems = items.map((item, index) => ({
			item,
			index,
			searchableText: normalizeSearchText(
				`${item.label} ${item.searchText ?? ""}`,
			),
			searchableAliases: (item.aliases ?? []).map(normalizeSearchText),
		}));
		this.searchInputEl.disabled = items.length === 0;
		this.renderList();
	}

	/**
	 * Clears a non-empty search and returns true, so the owning modal can spend
	 * its first Esc on the search. Returns false when there is nothing to clear.
	 */
	clearSearch(): boolean {
		if (!this.query) return false;
		this.query = "";
		this.searchInputEl.value = "";
		this.renderList();
		this.searchInputEl.focus();
		return true;
	}

	focusSearchOnOpen(): void {
		if (document.body.classList.contains("is-mobile")) return;
		this.searchInputEl.focus();
	}

	refreshSelection(): void {
		for (const { item, input } of this.renderedRows) {
			input.checked = this.options.isSelected(item);
			input.closest("label")?.classList.toggle("is-selected", input.checked);
		}
		this.updateSummary();
	}

	/** Items whose own text, or else one of whose aliases, has every query word. */
	private getMatchingItems(): MatchedItem<T>[] {
		const tokens = normalizeSearchText(this.query.trim())
			.split(/\s+/)
			.filter(Boolean);
		if (tokens.length === 0) return this.indexedItems;
		const hasTokens = (text: string) => tokens.every((token) => text.includes(token));
		const matches: MatchedItem<T>[] = [];
		for (const indexed of this.indexedItems) {
			if (hasTokens(indexed.searchableText)) {
				matches.push(indexed);
				continue;
			}
			const at = indexed.searchableAliases.findIndex(hasTokens);
			if (at >= 0) matches.push({ ...indexed, alias: indexed.item.aliases?.[at] });
		}
		return matches;
	}

	/** A list too long to build at once starts with what is selected. */
	private inDisplayOrder(matches: MatchedItem<T>[]): MatchedItem<T>[] {
		if (matches.length <= RENDER_BATCH_SIZE) return matches;
		const selected: MatchedItem<T>[] = [];
		const unselected: MatchedItem<T>[] = [];
		for (const indexed of matches) {
			(this.options.isSelected(indexed.item) ? selected : unselected).push(
				indexed,
			);
		}
		return [...selected, ...unselected];
	}

	private renderList(): void {
		this.listEl.replaceChildren();
		this.renderedRows = [];
		this.listEl.scrollTop = 0;
		this.matches = this.inDisplayOrder(this.getMatchingItems());

		if (this.matches.length === 0) {
			const empty = this.listEl.createDiv({ cls: "qa-searchable-multi-select__empty" });
			empty.setAttribute("role", "status");
			empty.textContent = this.indexedItems.length
				? `No options match “${this.query.trim()}”`
				: (this.options.emptyText ?? "No options available");
		}

		this.renderNextBatch();
		this.updateSummary(this.matches.length);
	}

	private focusLastOption(): void {
		while (this.renderedRows.length < this.matches.length) this.renderNextBatch();
		this.renderedRows.at(-1)?.input.focus();
	}

	private renderNextBatch(): void {
		const start = this.renderedRows.length;
		for (const indexed of this.matches.slice(start, start + RENDER_BATCH_SIZE)) {
			this.renderRow(indexed);
		}
	}

	private renderRow(indexed: MatchedItem<T>): void {
		const { item, index, alias } = indexed;
		const row = this.listEl.createEl("label", { cls: "qa-searchable-multi-select__option" });
		const text = row.createSpan({ cls: "qa-searchable-multi-select__option-text" });
		text.createSpan({ cls: "qa-searchable-multi-select__option-label", text: alias ?? item.label });
		if (alias !== undefined) {
			// As in the quick switcher: the alias that matched, the item beneath.
			text.createSpan({ cls: "qa-searchable-multi-select__option-note", text: item.label });
			addAliasFlair(row, "qa-searchable-multi-select__option-flair");
		}
		const input = row.createEl("input", { type: "checkbox" });
		input.name = `qa-multi-select-${this.instanceId}`;
		input.id = `qa-multi-select-${this.instanceId}-${index}`;
		input.checked = this.options.isSelected(item);
		row.htmlFor = input.id;
		row.classList.toggle("is-selected", input.checked);

		input.addEventListener("change", () => {
			this.options.onToggle(item, input.checked);
			this.refreshSelection();
		});
		input.addEventListener("keydown", (event) => {
			this.handleOptionKeydown(event, input);
		});

		this.renderedRows.push({ item, input });
	}

	private handleOptionKeydown(
		event: KeyboardEvent,
		input: HTMLInputElement,
	): void {
		const index = this.renderedRows.findIndex((row) => row.input === input);
		if (event.key === "ArrowDown") {
			event.preventDefault();
			if (index === this.renderedRows.length - 1) this.renderNextBatch();
			this.renderedRows[index + 1]?.input.focus();
			return;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			if (index === 0) this.searchInputEl.focus();
			else this.renderedRows[index - 1]?.input.focus();
			return;
		}
		if (event.key === "Home") {
			event.preventDefault();
			this.renderedRows[0]?.input.focus();
			return;
		}
		if (event.key === "End") {
			event.preventDefault();
			this.focusLastOption();
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			input.checked = !input.checked;
			input.dispatchEvent(new Event("change", { bubbles: true }));
			return;
		}
		if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
			event.preventDefault();
			this.searchInputEl.focus();
		}
	}

	private updateSummary(matchCount = this.getMatchingItems().length): void {
		const selectedCount =
			this.options.getSelectedCount?.() ??
			new Set(
				this.indexedItems
					.filter(({ item }) => this.options.isSelected(item))
					.map(({ item }) => item.key),
			).size;
		const selectedLabel = `${selectedCount} selected`;
		if (!this.query.trim()) {
			const count = this.indexedItems.length;
			this.summaryEl.textContent = `${selectedLabel} · ${count} ${count === 1 ? "option" : "options"}`;
			return;
		}
		this.summaryEl.textContent = `${selectedLabel} · ${matchCount} ${matchCount === 1 ? "match" : "matches"}`;
	}
}
