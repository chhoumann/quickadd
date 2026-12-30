import { App, TFile, type CachedMetadata } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { testFormatterRuntime } from "../../tests/helpers/formatterRuntime";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { UserCancelError } from "../errors/UserCancelError";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import type { PromptProvider } from "../interactive/promptProvider";
import { FieldSuggestionCache } from "../utils/FieldSuggestionCache";
import { CompleteFormatter } from "./completeFormatter";

const modalSpies = vi.hoisted(() => ({
	inputPrompt: vi.fn(),
	genericInputPrompt: vi.fn(),
	genericSuggester: vi.fn(),
	inputSuggester: vi.fn(),
	multiSuggester: vi.fn(),
	listInputPrompt: vi.fn(),
	vdatePrompt: vi.fn(),
	mathModal: vi.fn(),
}));

vi.mock("../gui/InputPrompt", () => ({
	default: class InputPromptMock {
		factory() {
			return { Prompt: modalSpies.inputPrompt };
		}
	},
}));

vi.mock("../gui/GenericInputPrompt/GenericInputPrompt", () => ({
	default: { Prompt: modalSpies.genericInputPrompt },
}));

vi.mock("../gui/GenericSuggester/genericSuggester", () => ({
	default: { Suggest: modalSpies.genericSuggester },
}));

vi.mock("../gui/InputSuggester/inputSuggester", () => ({
	default: Object.assign(
		class InputSuggesterMock {
			modalEl = { addClass: vi.fn() };
			promise = modalSpies.inputSuggester();
		},
		{ Suggest: modalSpies.inputSuggester },
	),
}));

vi.mock("../gui/MultiSuggester/multiSuggester", () => ({
	default: Object.assign(
		class MultiSuggesterMock {
			containerEl = { addClass: vi.fn() };
			waitForClose = modalSpies.multiSuggester();
		},
		{ Suggest: modalSpies.multiSuggester },
	),
}));

vi.mock("../gui/ListInputPrompt/ListInputPrompt", () => ({
	default: { Prompt: modalSpies.listInputPrompt },
}));

vi.mock("../gui/VDateInputPrompt/VDateInputPrompt", () => ({
	default: { Prompt: modalSpies.vdatePrompt },
}));

vi.mock("../gui/MathModal", () => ({
	MathModal: { Prompt: modalSpies.mathModal },
}));

function makeVaultApp(notes: Record<string, Record<string, unknown>> = {}) {
	const files = Object.keys(notes).map((path) => {
		const name = path.split("/").pop() ?? path;
		return Object.assign(new TFile(), {
			path,
			name,
			basename: name.replace(/\.md$/, ""),
			extension: "md",
		});
	});
	const app = new App();
	const getMarkdownFiles = vi.fn(() => files);
	app.vault.getMarkdownFiles = getMarkdownFiles;
	app.vault.getFiles = () => files;
	app.metadataCache.getFileCache = (file: TFile) =>
		({ frontmatter: notes[file.path] ?? {} }) as CachedMetadata;
	app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
		const wanted = linkpath.replace(/\.md$/, "").toLowerCase();
		return (
			files.find(
				(file) =>
					file.path.replace(/\.md$/, "").toLowerCase() === wanted ||
					file.basename.toLowerCase() === wanted,
			) ?? null
		);
	};
	app.fileManager.generateMarkdownLink = (file: TFile) => `[[${file.basename}]]`;
	return { app, getMarkdownFiles };
}

function makeFormatter(
	app: App,
	overrides: Partial<Pick<IChoiceExecutor, "interactive" | "promptProvider">> = {},
) {
	const plugin = {
		settings: {
			globalVariables: {},
			enableTemplatePropertyTypes: false,
		},
	} as never;
	const executor = {
		...createChoiceExecutor(),
		...overrides,
	} as IChoiceExecutor;
	return new CompleteFormatter(app, plugin, executor, testFormatterRuntime(app, plugin));
}

function expectNoModalsOpened() {
	expect(modalSpies.inputPrompt).not.toHaveBeenCalled();
	expect(modalSpies.genericInputPrompt).not.toHaveBeenCalled();
	expect(modalSpies.genericSuggester).not.toHaveBeenCalled();
	expect(modalSpies.inputSuggester).not.toHaveBeenCalled();
	expect(modalSpies.multiSuggester).not.toHaveBeenCalled();
	expect(modalSpies.listInputPrompt).not.toHaveBeenCalled();
	expect(modalSpies.vdatePrompt).not.toHaveBeenCalled();
	expect(modalSpies.mathModal).not.toHaveBeenCalled();
}

describe("formatter prompts routed through routePrompt", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		FieldSuggestionCache.getInstance().clear();
	});

	it("routes every formatter prompt through promptProvider even when interactive is false", async () => {
		const { app } = makeVaultApp({
			"People/Ada.md": { status: "active", owner: "[[Ada]]" },
		});
		const provider: Partial<PromptProvider> = {
			inputPrompt: vi.fn(async (header: string) => {
				if (header === "Enter a math expression") return "2+2";
				if (header.includes("missingField")) return "typed-fallback";
				if (header.includes("EmptyFolder")) return "custom-file";
				return `input:${header}`;
			}),
			datePrompt: vi.fn(async () => "2026-12-17"),
			suggester: vi.fn(async (_display, actual) => actual[0]),
			suggesterMulti: vi.fn(async (_display, actual) => [actual[0]]),
		};
		const formatter = makeFormatter(app, {
			interactive: false,
			promptProvider: provider as PromptProvider,
		});

		await expect(formatter.formatFileContent("{{VALUE}}")).resolves.toBe("input:Enter value");
		await expect(
			makeFormatter(app, {
				interactive: false,
				promptProvider: provider as PromptProvider,
			}).formatFileContent("{{VALUE|type:checkbox}}"),
		).resolves.toBe("true");
		await expect(formatter.formatFileContent("{{VALUE:title}}")).resolves.toBe("input:title");
		await formatter.formatFileContent("{{VDATE:due,YYYY-MM-DD}}");
		expect(provider.datePrompt).toHaveBeenCalledWith(
			"due",
			expect.objectContaining({ dateFormat: "YYYY-MM-DD" }),
		);
		await expect(formatter.formatFileContent("{{VALUE:a,b}}")).resolves.toBe("a");
		await expect(formatter.formatFileContent("{{VALUE:a,b|multi|format:inline}}")).resolves.toBe("a");
		await expect(formatter.formatFileContent("{{MVALUE}}")).resolves.toBe("2+2");
		await expect(formatter.formatFileContent("{{FIELD:status}}")).resolves.toBe("active");
		await expect(formatter.formatFileContent("{{FIELD:status|multi}}")).resolves.toBe("active");
		await expect(formatter.formatFileContent("{{FIELD:missingField}}")).resolves.toBe("typed-fallback");
		await expect(formatter.formatFileContent("{{FIELD:owner|link}}")).resolves.toBe("[[Ada]]");
		await expect(formatter.formatFileContent("{{FIELD:owner|multi|link}}")).resolves.toBe("[[Ada]]");
		await expect(formatter.formatFileContent("{{FILE:People}}")).resolves.toBe("Ada");
		await expect(formatter.formatFileContent("{{FILE:People|multi}}")).resolves.toBe("Ada");
		await expect(formatter.formatFileContent("{{FILE:EmptyFolder}}")).resolves.toBe("custom-file");

		expectNoModalsOpened();
	});

	it("asks a remote client for a typed list as a multi-select without options", async () => {
		const suggesterMulti = vi.fn(async () => ["Doe, Jane", "JD"]);
		const formatter = makeFormatter(makeVaultApp().app, {
			interactive: false,
			promptProvider: { suggesterMulti } as Partial<PromptProvider> as PromptProvider,
		});

		await expect(formatter.formatFileContent('{{VALUE:aliases|multi|label:Also known as|default:"Doe, Jane"|format:yaml}}'))
			.resolves.toBe('["Doe, Jane", "JD"]');
		expect(suggesterMulti).toHaveBeenCalledWith([], [], {
			placeholder: "Also known as", allowCustomInput: true, preselected: ["Doe, Jane"],
		});
		expectNoModalsOpened();
	});

	it.each([
		["anonymous VALUE", "{{VALUE}}"],
		["anonymous checkbox VALUE", "{{VALUE|type:checkbox}}"],
		["named VALUE", "{{VALUE:title}}"],
		["VDATE", "{{VDATE:due,YYYY-MM-DD}}"],
		["single-select VALUE", "{{VALUE:a,b}}"],
		["multi-select VALUE", "{{VALUE:a,b|multi}}"],
		["typed list VALUE", "{{VALUE:aliases|multi}}"],
		["MVALUE", "{{MVALUE}}"],
		["FIELD", "{{FIELD:status}}"],
		["FIELD link", "{{FIELD:owner|link}}"],
		["FILE", "{{FILE:People}}"],
	])(
		"aborts with ChoiceAbortError on headless runs for %s without opening modals or scanning vault",
		async (_label, template) => {
			const { app, getMarkdownFiles } = makeVaultApp({
				"People/Ada.md": { status: "active", owner: "[[Ada]]" },
			});
			const formatter = makeFormatter(app, { interactive: false });

			await expect(formatter.formatFileContent(template)).rejects.toBeInstanceOf(
				ChoiceAbortError,
			);
			expectNoModalsOpened();
			expect(getMarkdownFiles).not.toHaveBeenCalled();
		},
	);

	it.each([
		["anonymous VALUE", "{{VALUE}}"],
		["named VALUE", "{{VALUE:title}}"],
		["VDATE", "{{VDATE:due,YYYY-MM-DD}}"],
		["single-select VALUE", "{{VALUE:a,b}}"],
		["multi-select VALUE", "{{VALUE:a,b|multi}}"],
		["typed list VALUE", "{{VALUE:aliases|multi}}"],
		["MVALUE", "{{MVALUE}}"],
		["FIELD", "{{FIELD:status}}"],
		["FIELD link", "{{FIELD:owner|link}}"],
		["FILE", "{{FILE:People}}"],
	])(
		"maps a remote prompt dismissal to UserCancelError for %s",
		async (_label, template) => {
			const { app } = makeVaultApp({
				"People/Ada.md": { status: "active", owner: "[[Ada]]" },
			});
			const cancel = vi.fn(async () => {
				throw "No input given.";
			});
			const provider: Partial<PromptProvider> = {
				inputPrompt: cancel,
				datePrompt: cancel,
				suggester: cancel,
				suggesterMulti: cancel,
			};
			const formatter = makeFormatter(app, {
				interactive: true,
				promptProvider: provider as PromptProvider,
			});

			await expect(formatter.formatFileContent(template)).rejects.toBeInstanceOf(
				UserCancelError,
			);
			expectNoModalsOpened();
		},
	);
});
