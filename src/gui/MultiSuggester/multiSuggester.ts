import type { App } from "obsidian";
import { Modal, Notice, Setting } from "obsidian";
import { normalizeDisplayItem } from "../suggesters/utils";
import { promptCancelled } from "../../errors/UserCancelError";
import { itemWithAlias } from "../../utils/fileSyntax";
import { GenericTextSuggester } from "../suggesters/genericTextSuggester";
import SearchableMultiSelect, {
	type SearchableMultiSelectItem,
} from "../SearchableMultiSelect/searchableMultiSelect";

interface MultiSuggesterOptions {
	/** Modal title / prompt header. */
	placeholder?: string;
	/** Allow typing a value that isn't in the option list (|custom). */
	allowCustomValue?: boolean;
	/** Optional token: a "Skip" affordance resolves an empty selection. */
	skippable?: boolean;
	/**
	 * Values pre-checked when the picker opens. Values in the option list are
	 * toggled on; others are added as pre-checked custom rows. The user can
	 * deselect any of them.
	 */
	preselected?: string[];
	/** Other names each item can be found by, by index (a note's aliases). */
	aliases?: string[][];
	/** Names the custom-value field suggests while typing, e.g. notes to link to. */
	customValueSuggestions?: string[];
}

// The suggestion list is rebuilt on every keystroke, one DOM row per name, and
// the names can be every note in the vault. The cap is the one the checklist
// above it and the one-page form's suggesters use.
const CUSTOM_VALUE_SUGGESTION_LIMIT = 200;

/**
 * A modal multi-select for `{{VALUE:a,b,c|multi}}`. Each option is a toggle;
 * the resolved value is the ordered list of selected option VALUES (display
 * labels map back to their values), followed by any custom additions. Resolves
 * `string[]` on Done, `[]` on Skip, and rejects (cancels the run) on
 * Cancel/Esc — mirroring GenericSuggester's reject-on-dismiss contract.
 */
export default class MultiSuggester extends Modal {
	public waitForClose: Promise<string[]>;
	private resolvePromise!: (values: string[]) => void;
	private rejectPromise!: (reason?: unknown) => void;
	private didSubmit = false;
	private skipped = false;

	private readonly items: string[];
	private readonly displayItems: string[];
	private readonly opts: MultiSuggesterOptions;
	private readonly selected = new Set<string>();
	private readonly customValues: string[] = [];
	private picker: SearchableMultiSelect<string>;
	private customValueSuggest?: GenericTextSuggester;
	// The in-progress custom-value text. Held on the instance (not a render-scoped
	// local) so submit() can fold an un-"Add"ed draft into the result instead of
	// silently dropping it.
	private draft = "";

	public static Suggest(
		app: App,
		displayItems: string[],
		items: string[],
		options: MultiSuggesterOptions = {},
	): Promise<string[]> {
		return new MultiSuggester(app, displayItems, items, options).waitForClose;
	}

	constructor(
		app: App,
		displayItems: string[],
		items: string[],
		options: MultiSuggesterOptions = {},
	) {
		super(app);
		this.items = items;
		this.displayItems =
			displayItems.length === items.length ? displayItems : items;
		this.opts = options;
		this.seedPreselection(options.preselected);
		this.waitForClose = new Promise<string[]>((resolve, reject) => {
			this.resolvePromise = resolve;
			this.rejectPromise = reject;
		});
		this.render();
		this.open();
		this.picker.focusSearchOnOpen();
	}

	// Obsidian handles Esc in the modal's scope before the search box sees the
	// key, so the first Esc clears a search here instead of closing the prompt.
	override onEscapeKey(evt: KeyboardEvent): void {
		if (this.picker.clearSearch()) {
			evt.preventDefault();
			return;
		}
		super.onEscapeKey(evt);
	}

	private selectValue(value: string): void {
		if (!this.items.includes(value) && !this.customValues.includes(value)) {
			this.customValues.push(value);
		}
		this.selected.add(value);
	}

	/**
	 * Pre-checks the given values before the first render. Option-list values are
	 * simply marked selected; values not in the list become pre-checked custom
	 * rows (deduped) so they render alongside the options. Blank entries are
	 * ignored. Order of the custom rows follows the preselection order.
	 */
	private seedPreselection(preselected?: string[]): void {
		if (!preselected?.length) return;
		for (const raw of preselected) {
			const value = raw?.trim();
			if (!value) continue;
			this.selectValue(value);
		}
	}

	private render() {
		this.containerEl.addClass(
			"quickAddModal",
			"qaSearchableMultiSelectModal",
			"qaMultiSuggester",
		);
		this.titleEl.setText(this.opts.placeholder ?? "Select one or more");
		const { contentEl } = this;
		this.customValueSuggest?.destroy();
		contentEl.empty();

		const list = contentEl.createDiv({ cls: "qa-multi-list" });
		this.picker = new SearchableMultiSelect(list, {
			items: this.getSearchableItems(),
			isSelected: ({ value }) => this.selected.has(value),
			onToggle: ({ value }, selected) => {
				if (selected) this.selected.add(value);
				else this.selected.delete(value);
			},
			getSelectedCount: () => this.selected.size,
		});

		if (this.opts.allowCustomValue) {
			const customSetting = new Setting(contentEl)
				.setName("Add a custom value")
				.addText((text) => {
					text
						.setPlaceholder("Not in the list…")
						.setValue(this.draft)
						.onChange((v) => (this.draft = v));
					text.inputEl.addClass("qa-multi-custom-input");
					if (this.opts.customValueSuggestions) {
						this.customValueSuggest = new GenericTextSuggester(
							this.app,
							text.inputEl,
							this.opts.customValueSuggestions,
							CUSTOM_VALUE_SUGGESTION_LIMIT,
						);
					}
					// Enter is the natural "commit this value" gesture; without it the
					// typed value is only added by the explicit "Add" button and is
					// otherwise silently lost.
					text.inputEl.addEventListener("keydown", (evt) => {
						if (evt.key === "Enter") {
							evt.preventDefault();
							this.commitDraft();
						}
					});
				})
				.addButton((btn) =>
					btn.setButtonText("Add").onClick(() => this.commitDraft()),
				);
			customSetting.settingEl.addClass("qa-multi-custom");
		}

		// Skip, Cancel, Done: the main action last, as in QuickAdd's other prompts.
		const buttons = new Setting(contentEl);
		buttons.settingEl.addClass("qa-multi-actions");
		if (this.opts.skippable) {
			buttons.addButton((btn) =>
				btn
					.setButtonText("Skip")
					.setTooltip("Leave empty")
					.onClick(() => {
						this.skipped = true;
						this.didSubmit = true;
						this.close();
					}),
			);
		}
		buttons.addButton((btn) =>
			btn.setButtonText("Cancel").onClick(() => this.close()),
		);
		buttons.addButton((btn) =>
			btn.setButtonText("Done").setCta().onClick(() => this.submit()),
		);
	}

	private getSearchableItems(): SearchableMultiSelectItem<string>[] {
		return [
			...this.items.map((value, index) => ({
				key: value,
				value,
				label: normalizeDisplayItem(this.displayItems[index] ?? value),
				searchText: value,
				aliases: this.opts.aliases?.[index],
			})),
			...this.customValues.map((value) => ({
				key: value,
				value,
				label: value,
			})),
		];
	}

	/**
	 * Commit the current custom-value draft into the selection. Returns `false`
	 * (with a Notice) for blank or duplicate input so the user gets feedback instead
	 * of a silent no-op; on success the draft is cleared and the list re-rendered with
	 * focus restored to the custom-value field for rapid multi-add.
	 */
	private commitDraft(): boolean {
		const trimmed = this.draft.trim();
		if (!trimmed) {
			new Notice("Enter a value to add.");
			return false;
		}
		const value = this.typedValue(trimmed);
		const alreadySelected =
			(this.items.includes(value) || this.customValues.includes(value)) &&
			this.selected.has(value);
		if (alreadySelected) {
			new Notice(`"${trimmed}" is already added.`);
			return false;
		}
		this.selectValue(value);
		this.draft = "";
		this.render();
		// render() rebuilds contentEl, dropping focus from the (now-recreated) custom
		// input; restore it so adding several values in a row stays fluid.
		this.focusCustomInput();
		return true;
	}

	/** A typed value, or the option one of whose aliases it is: an alias names its note. */
	private typedValue(typed: string): string {
		return itemWithAlias(this.items, this.opts.aliases ?? [], typed) ?? typed;
	}

	private focusCustomInput(): void {
		const input = this.contentEl.querySelector<HTMLInputElement>(
			".qa-multi-custom-input",
		);
		input?.focus();
	}

	private submit() {
		// Fold any non-empty, un-"Add"ed draft into the selection so a user who typed a
		// value and pressed Done (the common submit gesture) doesn't silently lose it.
		if (this.opts.allowCustomValue && this.draft.trim()) {
			this.selectValue(this.typedValue(this.draft.trim()));
			this.draft = "";
		}
		this.didSubmit = true;
		this.close();
	}

	/** Selected values in option order, then custom additions in add order. */
	private collectResult(): string[] {
		return [...this.items, ...this.customValues].filter((value) =>
			this.selected.has(value),
		);
	}

	onClose() {
		super.onClose();
		this.customValueSuggest?.destroy();
		if (this.didSubmit) {
			this.resolvePromise(this.skipped ? [] : this.collectResult());
		} else {
			this.rejectPromise(promptCancelled());
		}
	}
}
