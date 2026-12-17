import { createChoiceExecutor } from "../tests/helpers/createChoiceExecutor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type { IChoiceExecutor } from "./IChoiceExecutor";
import type QuickAdd from "./main";
import { QuickAddApi } from "./quickAddApi";
import { FieldSuggestionCache } from "./utils/FieldSuggestionCache";
import { testFormatterRuntime } from "../tests/helpers/formatterRuntime";

vi.mock("./quickAddSettingsTab", () => ({
	DEFAULT_SETTINGS: {},
	QuickAddSettingsTab: class {},
}));

vi.mock("./formatters/completeFormatter", () => ({
	CompleteFormatter: class CompleteFormatterMock {},
}));

const INLINE_CONTENT = `
Id:: 343434

\`\`\`ad-note
Id:: 121212
\`\`\`

\`\`\`js
Id:: 999999
\`\`\`
`;

function createApp(content: string): App {
	const file = { path: "QuickAdd-Issue-998/repro.md" } as TFile;
	return {
		vault: {
			getMarkdownFiles: () => [file],
			cachedRead: vi.fn(async () => content),
		},
		metadataCache: {
			getFileCache: vi.fn(() => ({ frontmatter: {} })),
		},
	} as unknown as App;
}

describe("QuickAddApi.fieldSuggestions.getFieldValues", () => {
	let variables: Map<string, unknown>;
	let choiceExecutor: IChoiceExecutor;
	let plugin: QuickAdd;

	beforeEach(() => {
		FieldSuggestionCache.getInstance().clear();
		variables = new Map<string, unknown>();
		choiceExecutor = {
			...createChoiceExecutor(),
			execute: vi.fn(),
			variables,
		} as unknown as IChoiceExecutor;
		plugin = {} as QuickAdd;
	});

	it("keeps code-block values excluded by default when includeInline is true", async () => {
		const app = createApp(INLINE_CONTENT);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const result = await api.fieldSuggestions.getFieldValues("Id", {
			includeInline: true,
		});

		expect(result).toEqual(["343434"]);
	});

	it("includes allowlisted code-block values when includeInlineCodeBlocks is provided", async () => {
		const app = createApp(INLINE_CONTENT);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const result = await api.fieldSuggestions.getFieldValues("Id", {
			includeInline: true,
			includeInlineCodeBlocks: ["ad-note"],
		});

		expect(result).toEqual(["121212", "343434"]);
	});

	it("does not scan inline values when includeInline is false", async () => {
		const app = createApp(INLINE_CONTENT);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const result = await api.fieldSuggestions.getFieldValues("Id", {
			includeInline: false,
			includeInlineCodeBlocks: ["ad-note"],
		});

		expect(result).toEqual([]);
	});

	it("caches results on repeated queries without re-reading the vault", async () => {
		const file = { path: "notes/task.md" } as TFile;
		const getMarkdownFiles = vi.fn(() => [file]);
		const getFileCache = vi.fn(() => ({ frontmatter: { status: "open" } }));
		const cachedRead = vi.fn(async () => "status:: blocked\n");
		const app = {
			vault: { getMarkdownFiles, cachedRead },
			metadataCache: { getFileCache },
		} as unknown as App;
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const first = await api.fieldSuggestions.getFieldValues("status", { includeInline: true });
		const second = await api.fieldSuggestions.getFieldValues("status", { includeInline: true });

		expect(first).toEqual(["blocked", "open"]);
		expect(second).toEqual(["blocked", "open"]);
		expect(getMarkdownFiles).toHaveBeenCalledTimes(1);
		expect(getFileCache).toHaveBeenCalledTimes(1);
		expect(cachedRead).toHaveBeenCalledTimes(1);
	});

	it("keeps distinct filter options in separate cache entries and respects clearCache", async () => {
		const workFile = { path: "work/a.md" } as TFile;
		const homeFile = { path: "home/b.md" } as TFile;
		const getMarkdownFiles = vi.fn(() => [workFile, homeFile]);
		const getFileCache = vi.fn((file: TFile) => ({
			frontmatter: { status: file.path.startsWith("work/") ? "shipping" : "resting" },
		}));
		const app = {
			vault: { getMarkdownFiles, cachedRead: vi.fn(async () => "") },
			metadataCache: { getFileCache },
		} as unknown as App;
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		expect(await api.fieldSuggestions.getFieldValues("status", { folder: "work" })).toEqual(["shipping"]);
		expect(await api.fieldSuggestions.getFieldValues("status", { folder: "home" })).toEqual(["resting"]);
		expect(getMarkdownFiles).toHaveBeenCalledTimes(2);

		// Clearing another field leaves "status" cached.
		api.fieldSuggestions.clearCache("priority");
		expect(await api.fieldSuggestions.getFieldValues("status", { folder: "work" })).toEqual(["shipping"]);
		expect(getMarkdownFiles).toHaveBeenCalledTimes(2);

		// Clearing "status" forces a fresh vault scan.
		api.fieldSuggestions.clearCache("status");
		expect(await api.fieldSuggestions.getFieldValues("status", { folder: "work" })).toEqual(["shipping"]);
		expect(getMarkdownFiles).toHaveBeenCalledTimes(3);
	});

	it("does not populate the cache when clearCache runs during an in-flight inline scan", async () => {
		let resolveRead!: (content: string) => void;
		let readCount = 0;
		const file = { path: "notes/a.md" } as TFile;
		const cachedRead = vi.fn(() => {
			readCount++;
			if (readCount === 1) {
				return new Promise<string>((resolve) => {
					resolveRead = resolve;
				});
			}
			return Promise.resolve("Id:: fresh\n");
		});
		const app = {
			vault: { getMarkdownFiles: () => [file], cachedRead },
			metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
		} as unknown as App;
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const pending = api.fieldSuggestions.getFieldValues("Id", { includeInline: true });
		api.fieldSuggestions.clearCache("Id");
		resolveRead("Id:: stale\n");

		expect(await pending).toEqual(["stale"]);
		expect(await api.fieldSuggestions.getFieldValues("Id", { includeInline: true })).toEqual(["fresh"]);
		expect(cachedRead).toHaveBeenCalledTimes(2);
	});

	it("skips caching incomplete inline results when a file read fails so a later call retries", async () => {
		let failFirst = true;
		const fileA = { path: "notes/a.md" } as TFile;
		const fileB = { path: "notes/b.md" } as TFile;
		const cachedRead = vi.fn(async (file: TFile) => {
			if (file.path === "notes/a.md" && failFirst) {
				failFirst = false;
				throw new Error("EACCES");
			}
			return file.path === "notes/a.md" ? "Id:: from-a\n" : "Id:: from-b\n";
		});
		const app = {
			vault: { getMarkdownFiles: () => [fileA, fileB], cachedRead },
			metadataCache: { getFileCache: () => ({ frontmatter: {} }) },
		} as unknown as App;
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		expect(await api.fieldSuggestions.getFieldValues("Id", { includeInline: true })).toEqual(["from-b"]);
		expect(await api.fieldSuggestions.getFieldValues("Id", { includeInline: true })).toEqual(["from-a", "from-b"]);
		// Third call now hits the cache populated by the complete second scan.
		expect(await api.fieldSuggestions.getFieldValues("Id", { includeInline: true })).toEqual(["from-a", "from-b"]);
		expect(cachedRead).toHaveBeenCalledTimes(4);
	});
});
