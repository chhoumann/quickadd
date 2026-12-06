import { describe, expect, it, vi } from "vitest";
import { App, TFile } from "obsidian";
import {
	finishTemplaterExecution,
	hasPendingTemplaterExecution,
	isTemplaterTriggerOnCreateEnabled,
	jumpToNextTemplaterCursorIfPossible,
	overwriteTemplaterOnce,
	templaterParseTemplate,
	withTemplaterFileCreationSuppressed,
} from "./templaterIntegration";

describe("isTemplaterTriggerOnCreateEnabled", () => {
	it.each([true, false])("reads the current local setting: %s", (enabled) => {
		const app = new App();
		Object.assign((app as any).plugins.plugins, {
			"templater-obsidian": {
				settings: { data_version: 2, trigger_on_file_creation_mode: "folder" },
			},
		});
		app.loadLocalStorage = vi.fn(() => ({ trigger_on_file_creation: enabled }));

		expect(isTemplaterTriggerOnCreateEnabled(app)).toBe(enabled);
		expect(app.loadLocalStorage).toHaveBeenCalledWith("templater-local-settings");
	});

	it.each([true, false])("preserves the legacy setting over local storage: %s", (enabled) => {
		const app = new App();
		Object.assign((app as any).plugins.plugins, {
			"templater-obsidian": { settings: { trigger_on_file_creation: enabled } },
		});
		app.loadLocalStorage = vi.fn(() => ({ trigger_on_file_creation: !enabled }));

		expect(isTemplaterTriggerOnCreateEnabled(app)).toBe(enabled);
		expect(app.loadLocalStorage).not.toHaveBeenCalled();
	});

	it.each([undefined, null, {}, [], "true", { trigger_on_file_creation: "true" }])(
		"ignores absent or malformed local settings: %j",
		(localSettings) => {
			const app = new App();
			Object.assign((app as any).plugins.plugins, { "templater-obsidian": { settings: {} } });
			app.loadLocalStorage = () => localSettings;

			expect(isTemplaterTriggerOnCreateEnabled(app)).toBe(false);
		},
	);

	it("requires the Templater plugin to be loaded", () => {
		const app = new App();
		app.loadLocalStorage = vi.fn(() => ({ trigger_on_file_creation: true }));

		expect(isTemplaterTriggerOnCreateEnabled(app)).toBe(false);
		expect(app.loadLocalStorage).not.toHaveBeenCalled();
	});
});

describe("templaterParseTemplate", () => {
	it("calls parse_template with the correct `this` context", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";

		const templater = {
			functions_generator: { ok: true },
			parse_template: async function (
				this: any,
				_opts: unknown,
				content: string,
			): Promise<string> {
				expect(this?.functions_generator?.ok).toBe(true);
				return `rendered:${content}`;
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = { templater };

		const result = await templaterParseTemplate(app as any, "hello", file as any);
		expect(result).toBe("rendered:hello");
		expect(hasPendingTemplaterExecution(app as any)).toBe(false);
	});

	it("triggers all-templates-executed and tears down once after finishing a tagged parse", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(),
				functions_generator: { teardown },
				parse_template: async (_opts: unknown, content: string) => content.replace("<% x %>", "done"),
			},
		};

		expect(await templaterParseTemplate(app as any, "<% x %>", file as any)).toBe("done");
		expect(hasPendingTemplaterExecution(app as any)).toBe(true);
		expect(trigger).not.toHaveBeenCalled();

		await finishTemplaterExecution(app as any);
		expect(hasPendingTemplaterExecution(app as any)).toBe(false);
		expect(trigger).toHaveBeenCalledExactlyOnceWith("templater:all-templates-executed");
		expect(teardown).toHaveBeenCalledTimes(1);

		await finishTemplaterExecution(app as any);
		expect(trigger).toHaveBeenCalledTimes(1);
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("tears down without firing callbacks when trigger is false", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(),
				functions_generator: { teardown },
				parse_template: async () => "",
			},
		};

		await templaterParseTemplate(app as any, "<%* hook() %>", file as any);
		await finishTemplaterExecution(app as any, { trigger: false });

		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("defers firing and teardown while Templater has pending file tasks", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(["Other.md"]),
				functions_generator: { teardown },
				parse_template: async () => "ok",
			},
		};

		await templaterParseTemplate(app as any, "<% x %>", file as any);
		await finishTemplaterExecution(app as any);

		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).not.toHaveBeenCalled();
	});

	it("does not double-fire when overwriteTemplaterOnce settles an earlier parse", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		(app as any).workspace.trigger = trigger;
		(app as any).workspace.on = vi.fn(() => ({}));
		(app as any).workspace.offref = vi.fn();
		(app as any).vault.read = vi.fn(async () => "<% remaining %>");
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(),
				functions_generator: { teardown },
				parse_template: async () => "<% remaining %>",
				overwrite_file_commands: vi.fn(async () => {}),
			},
		};

		await templaterParseTemplate(app as any, "<% first %>", file as any);
		await overwriteTemplaterOnce(app as any, file as any, { postWait: false });
		expect(hasPendingTemplaterExecution(app as any)).toBe(false);

		await finishTemplaterExecution(app as any);
		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).not.toHaveBeenCalled();
	});

	it("keeps an outer parse alive when a nested capture finishes or aborts first", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		const outerOwner = {};
		const innerPlainOwner = {};
		const innerTaggedOwner = {};
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(),
				functions_generator: { teardown },
				parse_template: async (_opts: unknown, content: string) => {
					if (content === "<% outer %>") {
						// Plain nested capture finishes and aborts without touching outer.
						await finishTemplaterExecution(app as any, { owner: innerPlainOwner, trigger: true });
						await finishTemplaterExecution(app as any, { owner: innerPlainOwner, trigger: false });
						expect(hasPendingTemplaterExecution(app as any, outerOwner)).toBe(true);
						expect(trigger).not.toHaveBeenCalled();
						expect(teardown).not.toHaveBeenCalled();

						// Tagged nested capture aborts before outer completes: teardown stays deferred.
						await templaterParseTemplate(app as any, "<% inner %>", file as any, innerTaggedOwner);
						await finishTemplaterExecution(app as any, { owner: innerTaggedOwner, trigger: false });
						expect(hasPendingTemplaterExecution(app as any, outerOwner)).toBe(true);
						expect(trigger).not.toHaveBeenCalled();
						expect(teardown).not.toHaveBeenCalled();
					}
					return "done";
				},
			},
		};

		await templaterParseTemplate(app as any, "<% outer %>", file as any, outerOwner);
		expect(trigger).not.toHaveBeenCalled();
		expect(teardown).not.toHaveBeenCalled();

		await finishTemplaterExecution(app as any, { owner: outerOwner, trigger: true });
		expect(trigger).toHaveBeenCalledExactlyOnceWith("templater:all-templates-executed");
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("preserves trigger=true from a committed nested capture if the outer capture aborts", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const teardown = vi.fn(async () => {});
		const outerOwner = {};
		const innerOwner = {};
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			templater: {
				files_with_pending_templates: new Set<string>(),
				functions_generator: { teardown },
				parse_template: async (_opts: unknown, content: string) => {
					if (content === "<% outer %>") {
						await templaterParseTemplate(app as any, "<% inner %>", file as any, innerOwner);
						await finishTemplaterExecution(app as any, { owner: innerOwner, trigger: true });
						expect(trigger).not.toHaveBeenCalled();
						expect(teardown).not.toHaveBeenCalled();
					}
					return "done";
				},
			},
		};

		await templaterParseTemplate(app as any, "<% outer %>", file as any, outerOwner);
		await finishTemplaterExecution(app as any, { owner: outerOwner, trigger: false });

		expect(trigger).toHaveBeenCalledExactlyOnceWith("templater:all-templates-executed");
		expect(teardown).toHaveBeenCalledTimes(1);
	});

	it("re-checks suppression after waiting on the teardown lock and retries once suppression ends", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const pendingFiles = new Set<string>();
		let releaseFirstTeardown!: () => void;
		let firstTeardownStarted!: () => void;
		const firstStarted = new Promise<void>((resolve) => { firstTeardownStarted = resolve; });
		const teardown = vi.fn()
			.mockImplementationOnce(async () => {
				firstTeardownStarted();
				await new Promise<void>((resolve) => { releaseFirstTeardown = resolve; });
			})
			.mockResolvedValue(undefined);
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { trigger_on_file_creation: true },
			templater: {
				files_with_pending_templates: pendingFiles,
				functions_generator: { teardown },
				parse_template: async () => "ok",
			},
		};

		// First parse holds the teardown lock.
		const ownerA = {};
		await templaterParseTemplate(app as any, "<% a %>", file as any, ownerA);
		const firstFinish = finishTemplaterExecution(app as any, { owner: ownerA });
		await firstStarted;

		// Second parse finishes while the first teardown still holds the lock.
		const ownerB = {};
		await templaterParseTemplate(app as any, "<% b %>", file as any, ownerB);
		const queuedFinish = finishTemplaterExecution(app as any, { owner: ownerB });

		// Suppression starts while queuedFinish is waiting on the lock.
		let releaseSuppression!: () => void;
		const suppression = withTemplaterFileCreationSuppressed(
			app as any,
			"Suppressed.md",
			async () => {
				await new Promise<void>((resolve) => { releaseSuppression = resolve; });
			},
		);

		releaseFirstTeardown();
		await firstFinish;
		await queuedFinish;

		// Queued teardown must NOT have run during the active suppression.
		expect(trigger).toHaveBeenCalledTimes(1);
		expect(teardown).toHaveBeenCalledTimes(1);

		releaseSuppression();
		await suppression;

		// Deferred teardown runs once suppression ends and pendingFiles clears.
		expect(trigger).toHaveBeenCalledTimes(2);
		expect(teardown).toHaveBeenCalledTimes(2);
	});

	it("retries a skipped teardown when a suppression for an initially-pending path exits after pendingFiles drains", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		const trigger = vi.fn();
		const pendingFiles = new Set<string>(["ExistingPending.md"]);
		const teardown = vi.fn(async () => {});
		(app as any).workspace.trigger = trigger;
		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { trigger_on_file_creation: true },
			templater: {
				files_with_pending_templates: pendingFiles,
				functions_generator: { teardown },
				parse_template: async () => "ok",
			},
		};

		const owner = {};
		await templaterParseTemplate(app as any, "<% a %>", file as any, owner);

		await withTemplaterFileCreationSuppressed(app as any, "ExistingPending.md", async () => {
			await finishTemplaterExecution(app as any, { owner });
			expect(trigger).not.toHaveBeenCalled();
			expect(teardown).not.toHaveBeenCalled();
			// Simulate Templater finishing the initially-pending file while suppression is still active.
			pendingFiles.delete("ExistingPending.md");
		});

		expect(trigger).toHaveBeenCalledExactlyOnceWith("templater:all-templates-executed");
		expect(teardown).toHaveBeenCalledTimes(1);
	});
});

describe("jumpToNextTemplaterCursorIfPossible", () => {
	it("calls jump_to_next_cursor_location with the correct `this` context", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";

		(app as any).workspace.getActiveFile = () => file;
		(app as any).workspace.getActiveViewOfType = () => ({
			file,
			editor: { getCursor: () => ({ line: 1, ch: 2 }) },
		});

		const editorHandler = {
			plugin: { ok: true },
			jump_to_next_cursor_location: async function (
				this: any,
				_targetFile: unknown,
				_autoJump: unknown,
			): Promise<void> {
				expect(this?.plugin?.ok).toBe(true);
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: true },
			editor_handler: editorHandler,
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(false);
	});

	it("returns true when Templater moves the active editor cursor", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		let cursor = { line: 1, ch: 2 };

		(app as any).workspace.getActiveFile = () => file;
		(app as any).workspace.getActiveViewOfType = () => ({
			file,
			editor: { getCursor: () => cursor },
		});

		const editorHandler = {
			jump_to_next_cursor_location: async () => {
				cursor = { line: 3, ch: 4 };
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: true },
			editor_handler: editorHandler,
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(true);
	});

	it("returns true when Templater consumes a cursor marker at the current position", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		let content = "<% tp.file.cursor() %>Capture text";

		(app as any).workspace.getActiveFile = () => file;
		(app as any).workspace.getActiveViewOfType = () => ({
			file,
			editor: {
				getCursor: () => ({ line: 0, ch: 0 }),
				getValue: () => content,
			},
		});

		const editorHandler = {
			jump_to_next_cursor_location: async () => {
				content = "Capture text";
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: true },
			editor_handler: editorHandler,
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(true);
	});

	it("returns true when Templater consumes an ordered cursor marker", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";
		let content = "<% tp.file.cursor(1) %>Capture text";

		(app as any).workspace.getActiveFile = () => file;
		(app as any).workspace.getActiveViewOfType = () => ({
			file,
			editor: {
				getCursor: () => ({ line: 0, ch: 0 }),
				getValue: () => content,
			},
		});

		const editorHandler = {
			jump_to_next_cursor_location: async () => {
				content = "Capture text";
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: true },
			editor_handler: editorHandler,
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(true);
	});

	it("returns false when Templater neither moves nor consumes a cursor marker", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";

		(app as any).workspace.getActiveFile = () => file;
		(app as any).workspace.getActiveViewOfType = () => ({
			file,
			editor: {
				getCursor: () => ({ line: 1, ch: 2 }),
				getValue: () => "Capture text",
			},
		});

		const editorHandler = {
			jump_to_next_cursor_location: async () => {
				// Templater returns void even when no cursor marker exists.
				await Promise.resolve();
			},
		};

		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: true },
			editor_handler: editorHandler,
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(false);
	});

	it("returns false when Templater auto jump is disabled", async () => {
		const app = new App();
		const file = new TFile();
		file.path = "QA.md";
		file.extension = "md";

		(app as any).workspace.getActiveFile = () => file;
		(app as any).plugins.plugins["templater-obsidian"] = {
			settings: { auto_jump_to_cursor: false },
		};

		await expect(
			jumpToNextTemplaterCursorIfPossible(app as any, file as any),
		).resolves.toBe(false);
	});
});
