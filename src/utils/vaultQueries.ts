import type { App, TFile } from "obsidian";
import { TFolder } from "obsidian";
import { FieldSuggestionFileFilter, hasFileFilter } from "./FieldSuggestionFileFilter";
import type { FieldFilter } from "./FieldSuggestionParser";
import type { ParsedFileToken } from "./fileSyntax";
import { isPathWithinFolder } from "./pathUtils";
import { frontmatterMatchesProperty } from "./propertyFilter";
import { noteTags } from "./tagNormalizer";

export function getAllFolderPathsInVault(app: App): string[] {
	return app.vault
		.getAllLoadedFiles()
		.filter((f) => f instanceof TFolder)
		.map((folder) => folder.path);
}

export function isFolder(app: App, path: string): boolean {
	const abstractItem = app.vault.getAbstractFileByPath(path);

	return !!abstractItem && abstractItem instanceof TFolder;
}

export function getMarkdownFilesInFolder(app: App, folderPath: string): TFile[] {
	// Segment-bounded, so folder "Projects" never matches "ProjectsArchive/x.md"
	// or "Projects.md". Callers that pre-append "/" (CaptureChoiceEngine,
	// collectChoiceRequirements) and callers that pass a bare folder name (AI
	// tools, AIAssistant) scope identically. An empty path means the whole vault.
	return app.vault
		.getMarkdownFiles()
		.filter((f) => isPathWithinFolder(f.path, folderPath));
}

export function getMarkdownFilesWithTag(app: App, tag: string): TFile[] {
	const targetTag = tag.replace(/^#/, "");

	return app.vault.getMarkdownFiles().filter((f: TFile) => {
		return noteTags(app.metadataCache.getFileCache(f)).includes(targetTag);
	});
}

export function getMarkdownFilesMatchingFilter(
	app: App,
	filter: FieldFilter,
): TFile[] {
	return FieldSuggestionFileFilter.filterFiles(
		app.vault.getMarkdownFiles(),
		filter,
		(file) => app.metadataCache.getFileCache(file),
	);
}

/**
 * Markdown files whose frontmatter matches a property target:
 *   - `value === undefined` → presence mode: the file HAS the field (any value,
 *     including an empty/`null` value — Obsidian stores an empty property as `null`).
 *   - otherwise → the field equals `value` (see {@link frontmatterMatchesProperty}).
 *
 * An optional {@link FieldFilter} (folder / tag / property / exclude-*) is
 * applied via the same {@link FieldSuggestionFileFilter} used by `{{FILE:}}`,
 * so the pipe-filter grammar behaves identically across features.
 */
export function getMarkdownFilesWithProperty(
	app: App,
	field: string,
	value?: string,
	filter?: FieldFilter,
): TFile[] {
	let files = app.vault.getMarkdownFiles().filter((f: TFile) =>
		frontmatterMatchesProperty(app.metadataCache.getFileCache(f)?.frontmatter, { field, value }),
	);

	if (filter && hasFileFilter(filter)) {
		files = FieldSuggestionFileFilter.filterFiles(
			files,
			filter,
			(file) => app.metadataCache.getFileCache(file),
		);
	}

	return files;
}

/** The files a `{{FILE:...}}` picker offers: its `|type:` files, then its filters. */
export function getFileTokenFiles(app: App, parsed: ParsedFileToken): TFile[] {
	const { extensions } = parsed;
	const files = !extensions
		? app.vault.getMarkdownFiles()
		: extensions === "any"
			? app.vault.getFiles()
			: app.vault
					.getFiles()
					.filter((file) => extensions.has(file.extension.toLowerCase()));
	return FieldSuggestionFileFilter.filterFiles(files, parsed.filter, (file) =>
		app.metadataCache.getFileCache(file),
	);
}
