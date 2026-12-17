import type { App } from "obsidian";
import { FieldSuggestionCache } from "../utils/FieldSuggestionCache";
import { FieldSuggestionFileFilter } from "../utils/FieldSuggestionFileFilter";
import { generateFieldCacheKey } from "../utils/FieldValueCollector";
import { InlineFieldParser } from "../utils/InlineFieldParser";
import { addPropertyValues } from "../utils/propertyValues";

const INLINE_READ_BATCH_SIZE = 50;

export function createFieldSuggestionsApi(app: App) {
	return {
		getFieldValues: async (
			fieldName: string,
			options?: {
				folder?: string;
				folders?: string[];
				tags?: string[];
				includeInline?: boolean;
				includeInlineCodeBlocks?: string[];
			},
		) => {
			const includeInline = options?.includeInline ?? false;
			const inlineCodeBlocks = includeInline
				? options?.includeInlineCodeBlocks
						?.map((value) => value.trim().toLowerCase())
						.filter((value) => value.length > 0)
				: undefined;
			const filters = {
				folder: options?.folder,
				folders: options?.folders,
				tags: options?.tags,
				inline: includeInline,
				inlineCodeBlocks,
			};

			const cache = FieldSuggestionCache.getInstance();
			const filterKey = generateFieldCacheKey(filters);
			const cacheKey = filterKey ? `api:${filterKey}` : "api";
			const cached = cache.get(fieldName, cacheKey);
			if (cached) {
				return Array.from(cached).sort();
			}

			const revision = cache.getRevision();
			let files = app.vault.getMarkdownFiles();
			files = FieldSuggestionFileFilter.filterFiles(
				files,
				filters,
				(file) => app.metadataCache.getFileCache(file),
			);

			const values = new Set<string>();

			for (const file of files) {
				const fileCache = app.metadataCache.getFileCache(file);

				addPropertyValues(values, fileCache?.frontmatter?.[fieldName]);
			}

			let hadReadError = false;
			if (filters.inline) {
				// Bound concurrent reads so large vaults don't serialize one file at a time.
				for (let i = 0; i < files.length; i += INLINE_READ_BATCH_SIZE) {
					const results = await Promise.all(
						files.slice(i, i + INLINE_READ_BATCH_SIZE).map(async (file) => {
							// One unreadable file must not abort the whole call.
							try {
								const content = await app.vault.cachedRead(file);
								return InlineFieldParser.getFieldValues(
									content,
									fieldName,
									{
										includeCodeBlocks: inlineCodeBlocks,
									},
								);
							} catch {
								// Ignore files whose contents cannot be read, but skip caching the partial scan.
								hadReadError = true;
								return null;
							}
						}),
					);
					for (const inlineValues of results) {
						if (!inlineValues) continue;
						inlineValues.forEach((v) => values.add(v));
					}
				}
			}

			if (!hadReadError) {
				cache.setIfRevision(fieldName, values, cacheKey, revision);
			}
			return Array.from(values).sort();
		},
		clearCache: (fieldName?: string) => {
			const cache = FieldSuggestionCache.getInstance();
			cache.clear(fieldName);
		},
	};
}
