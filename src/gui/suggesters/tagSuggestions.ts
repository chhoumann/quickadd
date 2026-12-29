import type { App } from "obsidian";
import { TAG_REGEX } from "../../constants";
import { getQuickAddInstance } from "../../quickAddInstance";
import type { InputPromptSuggest } from "../../types/inputPrompt";
import { TagIndex } from "../../utils/vaultIndex/TagIndex";
import { renderExactHighlight } from "./utils";

/** The vault's tags for the `#tag` at the cursor. */
export function tagSuggestions(app: App): InputPromptSuggest {
	const tagIndex = TagIndex.getInstance(app, getQuickAddInstance());
	// So a prompt sees tags that changed without a `resolved` event since.
	tagIndex.refresh();

	return ({ value, matchBefore }) => {
		const tag = matchBefore(TAG_REGEX);
		// Inside an open `[[`, `#` starts a heading.
		if (!tag || isInsideOpenWikilink(value, tag.start)) return;
		const query = tag[1];
		const lowerQuery = query.toLowerCase();
		const prefixMatches = tagIndex.getSortedTags()
			.filter((name) => name.replace(/^#/, "").toLowerCase().startsWith(lowerQuery));
		const fuzzyMatches = tagIndex.search(query)
			.filter(({ score }) => score !== undefined && score < 0.8)
			.map(({ item }) => item);

		return [...new Set([...prefixMatches, ...fuzzyMatches])].map((name) => ({
			label: name,
			insertText: name.startsWith("#") ? name : `#${name}`,
			replace: tag,
			render: (el) => renderExactHighlight(el, name, query),
		}));
	};
}

function isInsideOpenWikilink(value: string, position: number): boolean {
	const before = value.slice(0, position);
	return before.lastIndexOf("[[") > before.lastIndexOf("]]");
}
