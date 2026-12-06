import type { TFile, CachedMetadata } from "obsidian";
import type { FieldFilter } from "./FieldSuggestionParser";
import { isPathWithinFolder, normalizeVaultPathSeparators } from "./pathUtils";
import { frontmatterMatchesProperty } from "./propertyFilter";
import { noteTags, normalizeTag } from "./tagNormalizer";

/** Whether `filter` narrows which files qualify: a folder, tag, property or exclude-* filter. */
export function hasFileFilter(filter: FieldFilter): boolean {
	return Boolean(
		filter.folder ||
			filter.folders?.length ||
			filter.tags?.length ||
			filter.excludeFolders?.length ||
			filter.excludeTags?.length ||
			filter.excludeFiles?.length ||
			filter.properties?.length ||
			filter.excludeProperties?.length,
	);
}

export class FieldSuggestionFileFilter {
	static filterFiles(
		files: TFile[],
		filters: FieldFilter,
		metadataCache: (file: TFile) => CachedMetadata | null,
	): TFile[] {
		const includedFiles = this.applyInclusionFilters(files, filters, metadataCache);
		return this.applyExclusionFilters(includedFiles, filters, metadataCache);
	}

	private static applyInclusionFilters(
		files: TFile[],
		filters: FieldFilter,
		metadataCache: (file: TFile) => CachedMetadata | null,
	): TFile[] {
		let includedFiles = files;

		const folders = this.getIncludeFolders(filters);
		if (folders.length > 0) {
			includedFiles = includedFiles.filter(file =>
				folders.some(folder => isPathWithinFolder(file.path, folder))
			);
		}

		if (filters.tags && filters.tags.length > 0) {
			includedFiles = includedFiles.filter(file =>
				this.matchesTags(file, filters.tags ?? [], metadataCache, "all")
			);
		}

		const properties = filters.properties ?? [];
		if (properties.length > 0) {
			includedFiles = includedFiles.filter(file => {
				const frontmatter = metadataCache(file)?.frontmatter;
				return properties.every(clause => frontmatterMatchesProperty(frontmatter, clause));
			});
		}

		return includedFiles;
	}

	private static applyExclusionFilters(
		files: TFile[],
		filters: FieldFilter,
		metadataCache: (file: TFile) => CachedMetadata | null,
	): TFile[] {
		const excludeFolders = this.normalizedFolders(filters.excludeFolders ?? []);
		const excludeProperties = filters.excludeProperties ?? [];
		return files.filter(file =>
			!excludeFolders.some(folder => isPathWithinFolder(file.path, folder)) &&
			!(filters.excludeTags?.length && this.matchesTags(file, filters.excludeTags, metadataCache, "any")) &&
			!(filters.excludeFiles?.length && filters.excludeFiles.some(target => this.matchesFile(file, target))) &&
			!(excludeProperties.length > 0 && excludeProperties.some(clause =>
				frontmatterMatchesProperty(metadataCache(file)?.frontmatter, clause)))
		);
	}

	private static getIncludeFolders(filters: FieldFilter): string[] {
		const folders = filters.folders?.length
			? filters.folders
			: filters.folder
				? [filters.folder]
				: [];

		return this.normalizedFolders(folders);
	}

	/** A blank folder (`|exclude-folder:` with no value yet) filters nothing. */
	private static normalizedFolders(folders: string[]): string[] {
		return [...new Set(folders.map(normalizeVaultPathSeparators).filter(Boolean))];
	}

	private static matchesTags(
		file: TFile,
		requiredTags: string[],
		metadataCache: (file: TFile) => CachedMetadata | null,
		mode: "all" | "any",
	): boolean {
		const metadata = metadataCache(file);
		if (!metadata) {
			return false;
		}

		const fileTags = noteTags(metadata);
		const normalizedRequiredTags = requiredTags
			.map(normalizeTag)
			.filter(Boolean);

		const matchesRequiredTag = (requiredTag: string) =>
			fileTags.some(fileTag =>
				fileTag === requiredTag || fileTag.startsWith(requiredTag + "/")
			);

		return mode === "all"
			? normalizedRequiredTags.every(matchesRequiredTag)
			: normalizedRequiredTags.some(matchesRequiredTag);
	}

	private static matchesFile(file: TFile, targetFile: string): boolean {
		return file.name === targetFile || file.path === targetFile;
	}
}
