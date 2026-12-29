import type { App } from "obsidian";
import { TFile } from "obsidian";
import { FILE_LINK_REGEX } from "../../constants";
import { getQuickAddInstance } from "../../quickAddInstance";
import type { InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { getOwnerWindow } from "../../utils/activeWindow";
import { FileIndex, type SearchResult } from "../../utils/vaultIndex/FileIndex";
import { normalizeForSearch } from "../../utils/vaultIndex/normalizeForSearch";
import { renderExactHighlight } from "./utils";

const ATTACHMENT_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "svg", "pdf", "mp4", "webm", "mov", "canvas"];
const PILLS: Partial<Record<SearchResult["matchType"], string>> = {
	alias: "alias",
	heading: "H",
	block: "^",
	unresolved: "unresolved",
};

/** Notes, headings, blocks and attachments for the `[[link` at the cursor. */
export function noteLinkSuggestions(app: App, sourcePathOverride?: string): InputPromptSuggest {
	const index = FileIndex.getInstance(app, getQuickAddInstance());
	void index.ensureIndexed();

	const sourcePath = () => sourcePathOverride ?? app.workspace.getActiveFile()?.path ?? "";
	const sourceFolder = () => {
		const path = sourcePath();
		// Works for both existing and not-yet-created paths.
		return path ? normalizeFolder(app.fileManager.getNewFileParent(path)?.path) : "";
	};

	const search = (query: string, isEmbed: boolean): SearchResult[] => {
		// "#^" before "#": a block reference holds both.
		if (query.includes("#^")) return searchBlocks(index, query);
		if (query.indexOf("#") > 0) return searchHeadings(index, query);
		if (query.startsWith("./") || query.startsWith("../")) return searchRelative(index, sourceFolder(), query);
		if (isEmbed) return searchAttachments(app, query);
		// An override's note isn't the active file, which must not bias the ranking.
		const currentFile = sourcePathOverride ? undefined : app.workspace.getActiveFile() ?? undefined;
		return index.search(query, { currentFile, currentFolder: sourceFolder() });
	};

	const linkTo = ({ file, matchType, displayText }: SearchResult, isEmbed: boolean): string => {
		const isNote = !isEmbed && matchType !== "unresolved" && matchType !== "heading" && matchType !== "block";
		const note = isNote ? app.vault.getAbstractFileByPath(file.path) : null;
		if (note instanceof TFile) {
			return app.fileManager.generateMarkdownLink(note, sourcePath(), "", matchType === "alias" ? displayText : "");
		}
		return `[[${matchType === "unresolved" ? displayText.replace(/\.md$/, "") : displayText}]]`;
	};

	return ({ value, matchBefore }) => {
		const link = matchBefore(FILE_LINK_REGEX);
		if (!link) return;
		const query = link[1];
		const isEmbed = value[link.start - 1] === "!";
		return search(query, isEmbed).map((result): InputPromptSuggestion => ({
			label: result.displayText,
			replace: link,
			get insertText() {
				return linkTo(result, isEmbed);
			},
			render: (el) => renderRow(app, el, result, query),
		}));
	};
}

function normalizeFolder(path?: string | null): string {
	return !path || path === "/" ? "" : path.replace(/\/+$/, "");
}

function searchHeadings(index: FileIndex, input: string): SearchResult[] {
	const [fileName, headingQuery = ""] = input.split("#");
	const file = index.searchFiles(fileName, {}, 1)[0]?.file;
	if (!file) return [];
	return index.getHeadings(file)
		.filter((heading) => normalizeForSearch(heading).includes(normalizeForSearch(headingQuery)))
		.map((heading) => ({ file, score: 0, matchType: "heading", displayText: `${file.basename}#${heading}` }));
}

function searchBlocks(index: FileIndex, input: string): SearchResult[] {
	const [fileName, blockQuery = ""] = input.split("#^");
	const file = index.searchFiles(fileName, {}, 1)[0]?.file;
	if (!file) return [];
	return index.getBlockIds(file)
		.filter((blockId) => normalizeForSearch(blockId).includes(normalizeForSearch(blockQuery)))
		.map((blockId) => ({ file, score: 0, matchType: "block", displayText: `${file.basename}#^${blockId}` }));
}

function searchRelative(index: FileIndex, baseFolder: string, input: string): SearchResult[] {
	let query = input.startsWith("./") ? input.slice(2) : input;
	let currentFolder = baseFolder;
	// At the vault's root there is no parent to go up to.
	while (query.startsWith("../") && currentFolder) {
		currentFolder = currentFolder.split("/").slice(0, -1).join("/");
		query = query.slice(3);
	}
	const results = index.search(query, { currentFolder });
	return query ? results : results.filter(({ file }) => normalizeFolder(file.folder) === currentFolder);
}

function searchAttachments(app: App, query: string): SearchResult[] {
	const normalizedQuery = normalizeForSearch(query);
	return app.vault.getFiles()
		.filter((file) =>
			ATTACHMENT_EXTENSIONS.includes(file.extension.toLowerCase()) &&
			normalizeForSearch(file.basename).includes(normalizedQuery))
		.map((file) => ({
			file: {
				path: file.path,
				pathNormalized: normalizeForSearch(file.path),
				basename: file.basename,
				basenameNormalized: normalizeForSearch(file.basename),
				aliases: [],
				aliasesNormalized: [],
				headings: [],
				blockIds: [],
				tags: [],
				modified: file.stat.mtime,
				folder: normalizeFolder(file.parent?.path),
			},
			score: 0,
			matchType: "exact",
			displayText: file.name,
		}));
}

/** The row's main text, and the muted text that tells same-named rows apart. */
function rowTexts({ file, matchType, displayText }: SearchResult): [string, string] {
	switch (matchType) {
		case "alias":
			return [displayText, file.path];
		case "heading": {
			const [fileName, heading] = displayText.split("#");
			return [heading, fileName];
		}
		case "block": {
			const [fileName, blockId] = displayText.split("#^");
			return [blockId, fileName];
		}
		case "unresolved":
			return [displayText, "Unresolved link"];
		default:
			return [file.basename, file.path];
	}
}

function renderRow(app: App, el: HTMLElement, result: SearchResult, query: string): void {
	const { file, matchType } = result;
	const [mainText, subText] = rowTexts(result);
	el.addClass("qaFileSuggestionItem", `qa-suggest-${matchType}`);
	const content = el.createDiv({ cls: "qa-suggestion-content" });
	const mainTextEl = content.createSpan({ cls: "suggestion-main-text", text: mainText });
	if (matchType === "heading") renderExactHighlight(mainTextEl, mainText, query.split("#")[1]);
	const pill = PILLS[matchType];
	if (pill) content.createSpan({ cls: `qa-suggestion-pill qa-${matchType}-pill`, text: pill });
	el.createSpan({ cls: "suggestion-sub-text", text: subText });
	addHoverTooltip(app, el, file.path);
}

/** It lives in the list, so it goes when the list closes or is rebuilt. */
function addHoverTooltip(app: App, row: HTMLElement, path: string): void {
	const win = getOwnerWindow(row);
	let timer: number | undefined;
	let tooltip: HTMLElement | undefined;
	row.addEventListener("mouseenter", () => {
		timer = win.setTimeout(() => {
			const file = app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || !row.isConnected) return;
			const rect = row.getBoundingClientRect();
			tooltip = row.parentElement?.createDiv({ cls: "qa-file-tooltip" });
			tooltip?.createDiv({ cls: "qa-tooltip-header", text: file.basename });
			const content = tooltip?.createDiv({ cls: "qa-tooltip-content" });
			content?.createDiv({ text: `Path: ${file.path}` });
			content?.createDiv({ text: `Modified: ${new Date(file.stat.mtime).toLocaleDateString()}` });
			tooltip?.setCssStyles({ left: `${rect.right + 10}px`, top: `${rect.top}px` });
		}, 200);
	});
	row.addEventListener("mouseleave", () => {
		win.clearTimeout(timer);
		tooltip?.remove();
	});
}
