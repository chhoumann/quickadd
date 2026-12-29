import { type App, prepareFuzzySearch, type SearchResult, setIcon } from "obsidian";
import { asLink, isLinkOptionName, type LinkOption, pickedLink, rankLinkMatches } from "src/utils/fieldLinks";
import { markAliasSuggestion } from "./aliasFlair";
import { matchWithAliases } from "./rankMatches";
import { TextInputSuggest } from "./suggest";
import { renderHighlightRanges } from "./utils";

export interface LinkPick {
	link: string;
	label: string;
	/** Whether the property has this link already. Any other note is the user's own choice. */
	existing: boolean;
}

interface LinkRow {
	/** The option's key, or the typed name of a note that does not exist. */
	item: string;
	option?: LinkOption;
	match: SearchResult;
	alias?: string;
}

/**
 * The `{{FIELD:...|link}}` picker of the one-page form. It lists, ranks and links
 * as the run's own picker does (`suggestFieldLinks`): the property's notes first,
 * then any other note that is typed, then a link to a note that is not there yet.
 */
export class LinkPickerInputSuggest extends TextInputSuggest<LinkRow> {
	// Read once per visit to the input, because every note in the vault is an option.
	private options: Promise<LinkOption[]> | undefined;
	private readonly dropOptions = () => {
		this.options = undefined;
	};

	constructor(
		app: App,
		inputEl: HTMLInputElement,
		private readonly loadOptions: () => Promise<LinkOption[]>,
		private readonly onPick: (pick: LinkPick) => void,
	) {
		super(app, inputEl);
		inputEl.addEventListener("blur", this.dropOptions);
	}

	override destroy(): void {
		this.inputEl.removeEventListener("blur", this.dropOptions);
		super.destroy();
	}

	/** Lists what `loadOptions` gives now, also when the list is open or still being read. */
	reload(): void {
		if (!this.options) return;
		this.options = this.loadOptions();
		this.refresh();
	}

	async getSuggestions(query: string): Promise<LinkRow[]> {
		const name = query.trim();
		const reading = (this.options ??= this.loadOptions());
		const options = await reading;
		if (this.options !== undefined && this.options !== reading) return this.getSuggestions(query);
		const search = name ? prepareFuzzySearch(name) : () => ({ score: 0, matches: [] });
		const rows = options.flatMap((option): LinkRow[] => {
			const found = matchWithAliases(search, option.label, name ? option.aliases : []);
			return found ? [{ item: option.key, option, match: found.result, alias: found.alias }] : [];
		});
		const ranked = rankLinkMatches(name, rows, new Map(options.map((option) => [option.key, option])));
		if (!name || options.some((option) => isLinkOptionName(option, name))) return ranked;
		return [...ranked, { item: name, match: { score: Number.NEGATIVE_INFINITY, matches: [] } }];
	}

	renderSuggestion({ item, option, match, alias }: LinkRow, el: HTMLElement): void {
		el.addClass("qa-link-suggestion");
		el.toggleClass("is-unresolved", typeof option?.target === "string");
		if (!option) {
			el.addClass("mod-complex");
			el.createDiv({ cls: "suggestion-content" }).createDiv({ cls: "suggestion-title", text: `Link to ${asLink(item)}` });
			setIcon(el.createDiv({ cls: "suggestion-aux" }).createSpan({ cls: "suggestion-flair" }), "link");
			return;
		}
		if (alias === undefined) {
			renderHighlightRanges(el, option.label, match.matches);
			return;
		}
		const content = el.createDiv();
		renderHighlightRanges(content.createDiv({ cls: "suggestion-title" }), alias, match.matches);
		content.createDiv({ cls: "suggestion-note", text: option.label });
		markAliasSuggestion(el, content);
	}

	selectSuggestion({ item, option }: LinkRow): void {
		// The note's own path is not known yet. The run writes the link again from there.
		this.onPick({ link: pickedLink(this.app, option ? [option] : [], item, ""), label: option?.label ?? item, existing: option?.existing ?? false });
		this.inputEl.value = "";
		this.close();
	}
}
