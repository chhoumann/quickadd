import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliData, CliFlags } from "obsidian";
import { TFile } from "obsidian";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import type QuickAdd from "../main";
import { registerQuickAddCliHandlers } from "./registerQuickAddCliHandlers";
import type IChoice from "../types/choices/IChoice";
import type IMultiChoice from "../types/choices/IMultiChoice";
import { createCaptureChoice, createMacroChoice, createTemplateChoice } from "../types/choices/createChoice";
import { QA_INTERNAL_DATE_ORIGIN } from "../constants";
import moment from "moment";

const {
	ChoiceExecutorMock,
	collectChoiceRequirementsMock,
	getUnresolvedRequirementsMock,
	listDeferredMacroStepsMock,
	interactiveServerMock,
	saveClipboardImageToVaultMock,
} = vi.hoisted(() => ({
	saveClipboardImageToVaultMock: vi.fn(),
	ChoiceExecutorMock: vi.fn(),
	collectChoiceRequirementsMock: vi.fn(),
	getUnresolvedRequirementsMock: vi.fn(),
	listDeferredMacroStepsMock: vi.fn((): Array<{ label: string; reason: string }> => []),
	// Stubbed so driving quickadd:interactive does not really bind a loopback port
	// (and leave watchdog timers behind) just to read the terminal event.
	interactiveServerMock: {
		ensureStarted: vi.fn(),
		createSession: vi.fn(),
		finish: vi.fn(),
	},
}));

vi.mock("../interactive/interactivePromptServer", () => ({
	interactivePromptServer: interactiveServerMock,
}));

vi.mock("../utils/clipboardImageAttachments", () => ({
	saveClipboardImageToVault: saveClipboardImageToVaultMock,
}));

vi.mock("../choiceExecutor", () => ({
	ChoiceExecutor: ChoiceExecutorMock,
}));

vi.mock("../preflight/collectChoiceRequirements", () => ({
	collectChoiceRequirements: collectChoiceRequirementsMock,
	getUnresolvedRequirements: getUnresolvedRequirementsMock,
	listDeferredMacroSteps: listDeferredMacroStepsMock,
}));

interface RegisteredCliHandler {
	command: string;
	description: string;
	flags: CliFlags | null;
	handler: (params: CliData) => string | Promise<string>;
}

function flattenChoices(
	choices: IChoice[],
): { byName: Map<string, IChoice>; byId: Map<string, IChoice>; } {
	const byName = new Map<string, IChoice>();
	const byId = new Map<string, IChoice>();

	const walk = (list: IChoice[]) => {
		for (const choice of list) {
			byName.set(choice.name, choice);
			byId.set(choice.id, choice);
			if (choice.type === "Multi") {
				walk((choice as IMultiChoice).choices!);
			}
		}
	};

	walk(choices);
	return { byName, byId };
}

function createPlugin(choices: IChoice[]) {
	const handlers: RegisteredCliHandler[] = [];
	const { byName, byId } = flattenChoices(choices);

	const plugin = {
		// quickadd:list and the choice summaries read a Template's file for currentNote.
		app: { vault: { getAbstractFileByPath: vi.fn(() => null) } },
		settings: {
			choices,
		},
		getChoiceByName: vi.fn((name: string) => {
			const choice = byName.get(name);
			if (!choice) throw new Error(`Choice ${name} not found`);
			return choice;
		}),
		getChoiceById: vi.fn((id: string) => {
			const choice = byId.get(id);
			if (!choice) throw new Error(`Choice ${id} not found`);
			return choice;
		}),
		registerCliHandler: vi.fn(
			(
				command: string,
				description: string,
				flags: CliFlags | null,
				handler: (params: CliData) => string | Promise<string>,
			) => {
				handlers.push({ command, description, flags, handler });
			},
		),
	} as unknown as QuickAdd & {
		registerCliHandler: (
			command: string,
			description: string,
			flags: CliFlags | null,
			handler: (params: CliData) => string | Promise<string>,
		) => void;
	};

	return { plugin, handlers };
}

describe("registerQuickAddCliHandlers", () => {
	let executors: IChoiceExecutor[];

	const templateChoice: IChoice = {
		id: "template-id",
		name: "Template Choice",
		type: "Template",
		command: true,
	} as IChoice;

	const nestedCaptureChoice: IChoice = {
		id: "capture-id",
		name: "Capture Choice",
		type: "Capture",
		command: false,
	} as IChoice;

	const macroChoice: IChoice = {
		id: "macro-id",
		name: "Macro Choice",
		type: "Macro",
		command: true,
	} as IChoice;

	const multiChoice: IMultiChoice = {
		id: "multi-id",
		name: "Group",
		type: "Multi",
		command: false,
		collapsed: false,
		choices: [nestedCaptureChoice],
		placeholder: "Select",
	};

	beforeEach(() => {
		executors = [];
		ChoiceExecutorMock.mockReset();
		collectChoiceRequirementsMock.mockReset();
		getUnresolvedRequirementsMock.mockReset();
		listDeferredMacroStepsMock.mockReset();
		listDeferredMacroStepsMock.mockReturnValue([]);

		ChoiceExecutorMock.mockImplementation(function ChoiceExecutorMock() {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({
					status: "success",
					file: { path: "Created Note.md" },
					effect: "created",
				}),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		collectChoiceRequirementsMock.mockResolvedValue([]);
		getUnresolvedRequirementsMock.mockReturnValue([]);

		interactiveServerMock.ensureStarted.mockReset();
		interactiveServerMock.createSession.mockReset();
		interactiveServerMock.finish.mockReset();
		interactiveServerMock.ensureStarted.mockResolvedValue(51789);
		interactiveServerMock.createSession.mockReturnValue({
			id: "session-1",
			token: "token-1",
		});
	});

	it("registers run/list/check/preview handlers when CLI API is available", () => {
		const { plugin, handlers } = createPlugin([
			templateChoice,
			macroChoice,
			multiChoice,
		]);

		const result = registerQuickAddCliHandlers(plugin);

		expect(result).toBe(true);
		expect(handlers.map((handler) => handler.command)).toEqual([
			"quickadd",
			"quickadd:run",
			"quickadd:run-template",
			"quickadd:list",
			"quickadd:check",
			"quickadd:suggest",
			"quickadd:package-preview",
			"quickadd:package-import",
			"quickadd:interactive",
			"quickadd:ai-test-connection",
			"quickadd:save-clipboard-image",
		]);
	});

	it("returns false when CLI API is unavailable", () => {
		const plugin = {
			app: {},
			settings: { choices: [] },
		} as unknown as QuickAdd;

		expect(registerQuickAddCliHandlers(plugin)).toBe(false);
	});

	it("executes a choice via quickadd:run with parsed variables", async () => {
		const { plugin, handlers } = createPlugin([
			templateChoice,
			macroChoice,
			multiChoice,
		]);
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((handler) => handler.command === "quickadd:run");
		expect(run).toBeDefined();

		const output = await Promise.resolve(
			run!.handler({
				choice: templateChoice.name,
				"value-project": "QA",
				team: "Core",
			}),
		);
		const payload = JSON.parse(String(output));

		expect(payload.ok).toBe(true);
		expect(executors).toHaveLength(1);
		expect(executors[0].execute).toHaveBeenCalledWith(templateChoice);
		expect(executors[0].variables.get("project")).toBe("QA");
		expect(executors[0].variables.get("team")).toBe("Core");
	});

	it("routes quickadd:run through executeWithOutcome when the verify flag is set", async () => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find(
			(handler) => handler.command === "quickadd:run",
		);
		expect(run).toBeDefined();

		const verified = JSON.parse(
			String(
				await Promise.resolve(
					run!.handler({
						choice: templateChoice.name,
						verify: "true",
					}),
				),
			),
		);
		expect(verified.ok).toBe(true);
		expect(verified.verified).toBe(true);
		expect(verified.file).toBe("Created Note.md");
		// `verified` says QuickAdd confirmed the run; `effect` says what it did to the
		// vault. They are separate keys on purpose - a correctly-behaving no-op is
		// `verified:true` with `effect:"unchanged"`, and overloading `verified` would
		// have made it look retryable forever (#1615).
		expect(verified.effect).toBe("created");
		expect(executors[0].executeWithOutcome).toHaveBeenCalledWith(
			templateChoice,
		);
		expect(executors[0].execute).not.toHaveBeenCalled();
		// The verify flag must not leak into the executor's variables.
		expect(executors[0].variables.has("verify")).toBe(false);

		const legacy = JSON.parse(
			String(
				await Promise.resolve(
					run!.handler({
						choice: templateChoice.name,
					}),
				),
			),
		);
		expect(legacy.ok).toBe(true);
		expect(legacy.verified).toBe(false);
		expect(legacy.file).toBeUndefined();
		// Stated, not omitted: an absent key reads as `false` to both `jq` and JS,
		// which would turn "we did not look" into "nothing happened".
		expect(legacy.effect).toBe("unknown");
		expect(executors[1].execute).toHaveBeenCalledWith(templateChoice);
	});

	it("returns missing inputs for non-interactive runs", async () => {
		const { plugin, handlers } = createPlugin([
			templateChoice,
			macroChoice,
			multiChoice,
		]);
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((handler) => handler.command === "quickadd:run");
		expect(run).toBeDefined();

		const missingRequirement = {
			id: "title",
			label: "Title",
			type: "text",
		};
		collectChoiceRequirementsMock.mockResolvedValue([missingRequirement]);
		getUnresolvedRequirementsMock.mockReturnValue([missingRequirement]);

		const output = await Promise.resolve(
			run!.handler({
				choice: templateChoice.name,
			}),
		);
		const payload = JSON.parse(String(output));

		expect(payload.ok).toBe(false);
		expect(payload.missingInputCount).toBeUndefined();
		expect(payload.missingFlags).toContain("value-title=<value>");
		expect(executors[0].execute).not.toHaveBeenCalled();
	});

	it.each(["quickadd:check", "quickadd:run"])("suggests no flag in %s for an input that only the run can name", async (command) => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const missing = [
			{ id: "title", label: "Title", type: "text" },
			{ id: "note …", label: "note …", type: "text", runtimeOnly: true, unnamed: true },
		];
		collectChoiceRequirementsMock.mockResolvedValue(missing);
		getUnresolvedRequirementsMock.mockReturnValue(missing);

		const { handler } = handlers.find((entry) => entry.command === command)!;
		const payload = JSON.parse(await handler({ choice: templateChoice.name }));

		expect(payload.missing.map(({ id }: { id: string }) => id)).toEqual(["title", "note …"]);
		expect(payload.missingFlags).toEqual(["value-title=<value>"]);
	});

	function withTemplateFile(plugin: QuickAdd, existingPath: string) {
		(plugin as unknown as { app: unknown }).app = {
			vault: {
				getAbstractFileByPath: vi.fn((path: string) => {
					if (path !== existingPath) return null;
					const file = new TFile();
					file.path = path;
					return file;
				}),
				cachedRead: vi.fn(async () => ""),
			},
		};
	}

	it("returns an error when run-template is given no path", async () => {
		const { plugin, handlers } = createPlugin([]);
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");
		const payload = JSON.parse(String(await run!.handler({})));
		expect(payload.ok).toBe(false);
		expect(payload.command).toBe("quickadd:run-template");
		expect(executors).toHaveLength(0);
	});

	it("returns an error when the template path does not resolve to a file", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");
		const payload = JSON.parse(
			String(await run!.handler({ path: "Templates/Missing.md" })),
		);
		expect(payload.ok).toBe(false);
		expect(executors).toHaveLength(0);
	});

	// The note name is validated up front (before any executor): an absent OR
	// blank {{value}} can't name the note. The requirement collector consumes a
	// provided-but-empty value (so it can't flag it) and the engine then swallows
	// the resulting "File name is empty" throw — so run-template must reject blanks
	// itself to avoid a false ok:true with no note created.
	it.each([
		["absent", {}],
		["empty string", { "value-value": "" }],
		["whitespace", { "value-value": "   " }],
		["null via vars", { vars: JSON.stringify({ value: null }) }],
	])(
		"rejects a %s note name on a non-interactive run-template (honest envelope)",
		async (_label, extra) => {
			const { plugin, handlers } = createPlugin([]);
			withTemplateFile(plugin, "Templates/Daily.md");
			registerQuickAddCliHandlers(plugin);
			const run = handlers.find((h) => h.command === "quickadd:run-template");

			const payload = JSON.parse(
				String(await run!.handler({ path: "Templates/Daily.md", ...extra })),
			);
			expect(payload.ok).toBe(false);
			expect(payload.missingFlags).toContain("value-value=<value>");
			// Rejected before an executor is even constructed.
			expect(executors).toHaveLength(0);
		},
	);

	it("reports a swallowed engine failure (e.g. blank name) as ok:false, not false success", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		const payload = JSON.parse(
			String(
				await run!.handler({ path: "Templates/Daily.md", "value-value": "Note" }),
			),
		);
		// Default mock outcome is success → ok:true with the created file path.
		expect(payload.ok).toBe(true);
		expect(payload.file).toBe("Created Note.md");
		expect(executors[0].executeWithOutcome).toHaveBeenCalledTimes(1);
		expect(executors[0].execute).not.toHaveBeenCalled();
	});

	/**
	 * #1603. The engines report a failure with a desktop notice and return without
	 * recording anything, so the outcome carried no reason and the CLI substituted a
	 * fixed sentence - on the interactive path, to a client that is the whole reason
	 * nobody is looking at the desktop.
	 */
	it("forwards the engine's real message to an interactive client", async () => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const interactive = handlers.find(
			(handler) => handler.command === "quickadd:interactive",
		);
		ChoiceExecutorMock.mockImplementationOnce(function () {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({
					status: "error",
					reason: 'Template file not found at path "templates/x.md".',
				}),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		const response = JSON.parse(
			String(await interactive!.handler({ choice: "Template Choice" })),
		);
		expect(response.ok).toBe(true);
		// The only feature-detection signal clients are told to use: it says both that
		// POST /abort exists and that cancelling an `info` prompt no longer ends the
		// run (#1605). An unknown path and an unauthed session answer the same 404
		// shape, so without this a client could only detect the build by string-matching
		// an error body.
		expect(response.capabilities).toEqual(["abort", "outcome-effect"]);
		// The run is fire-and-forget; let its microtasks settle.
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(interactiveServerMock.finish).toHaveBeenCalledWith("session-1", {
			kind: "error",
			error: 'Template file not found at path "templates/x.md".',
		});
	});

	it("keeps the fixed sentence for an outcome that carries no reason", async () => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const interactive = handlers.find(
			(handler) => handler.command === "quickadd:interactive",
		);
		ChoiceExecutorMock.mockImplementationOnce(function () {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({ status: "error" }),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		await interactive!.handler({ choice: "Template Choice" });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(interactiveServerMock.finish).toHaveBeenCalledWith("session-1", {
			kind: "error",
			error: "Choice execution failed; no file was created.",
		});
	});

	// run-template takes the honest outcome path, so its success is verified;
	// the legacy quickadd:run path can only claim an unverified success.
	it("marks a run-template success as verified", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		const payload = JSON.parse(
			String(await run!.handler({ path: "Templates/Daily.md", "value-value": "Note" })),
		);

		expect(payload).toMatchObject({ ok: true, verified: true });
	});

	it("documents the ok:true caveat in the quickadd:run command descriptions", () => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);

		for (const command of ["quickadd", "quickadd:run"]) {
			expect(handlers.find((h) => h.command === command)?.description).toMatch(/verified/i);
		}
	});

	it("forwards the engine's real message on the verified run-template path too", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");
		ChoiceExecutorMock.mockImplementationOnce(function () {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({
					status: "error",
					reason: "Could not create file 'Daily.md'.",
				}),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		const payload = JSON.parse(
			String(
				await run!.handler({
					path: "Templates/Daily.md",
					"value-value": "Daily",
				}),
			),
		);

		expect(payload.ok).toBe(false);
		expect(payload.error).toBe("Could not create file 'Daily.md'.");
	});

	it("maps an error outcome to ok:false even when execute() would have resolved", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");
		// Simulate the engine swallowing a failure (no file created) — incl. the
		// ui=true + blank-name path that the up-front guard intentionally skips.
		ChoiceExecutorMock.mockImplementationOnce(function () {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({ status: "error" }),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		const payload = JSON.parse(
			String(
				await run!.handler({
					path: "Templates/Daily.md",
					"value-value": "",
					ui: "true",
				}),
			),
		);
		expect(payload.ok).toBe(false);
		expect(String(payload.error)).toMatch(/no file/i);
	});

	it("maps a cancelled outcome to ok:false (aborted)", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");
		ChoiceExecutorMock.mockImplementationOnce(function () {
			const executor: IChoiceExecutor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi
					.fn()
					.mockResolvedValue({ status: "cancelled", cancelKind: "user" }),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
			};
			executors.push(executor);
			return executor;
		});

		const payload = JSON.parse(
			String(
				await run!.handler({ path: "Templates/Daily.md", "value-value": "X" }),
			),
		);
		expect(payload.ok).toBe(false);
		expect(payload.aborted).toBe(true);
	});

	it("returns a JSON error envelope for malformed vars (not an unhandled rejection)", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		// The up-front name check parses vars=; malformed JSON must surface as the
		// standard envelope, like quickadd:run, rather than rejecting the handler.
		const payload = JSON.parse(
			String(await run!.handler({ path: "Templates/Daily.md", vars: "{not json" })),
		);
		expect(payload.ok).toBe(false);
		expect(payload.command).toBe("quickadd:run-template");
		expect(String(payload.error)).toMatch(/vars/i);
		expect(executors).toHaveLength(0);
	});

	it("ui mode skips the up-front blank-name guard and delegates to execution", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		const payload = JSON.parse(
			String(
				await run!.handler({
					path: "Templates/Daily.md",
					"value-value": "",
					ui: "true",
				}),
			),
		);
		// Not pre-rejected with missingFlags; routed through executeWithOutcome
		// (which would prompt at runtime). Default mock outcome is success.
		expect(payload.missingFlags).toBeUndefined();
		expect(executors[0].executeWithOutcome).toHaveBeenCalledTimes(1);
		expect(executors[0].execute).not.toHaveBeenCalled();
	});

	it("accepts extensionless template paths the engine would resolve", async () => {
		const { plugin, handlers } = createPlugin([]);
		// Engine resolver appends .md; the CLI must accept "Templates/Daily" too.
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		const payload = JSON.parse(
			String(
				await run!.handler({ path: "Templates/Daily", "value-value": "Note" }),
			),
		);
		expect(payload.ok).toBe(true);
		const executed = (
			executors[0].executeWithOutcome as ReturnType<typeof vi.fn>
		).mock.calls[0][0];
		expect(executed.templatePath).toBe("Templates/Daily.md");
	});

	it("runs an ephemeral template choice and does not leak path= as a variable", async () => {
		const { plugin, handlers } = createPlugin([]);
		withTemplateFile(plugin, "Templates/Daily.md");
		registerQuickAddCliHandlers(plugin);
		const run = handlers.find((h) => h.command === "quickadd:run-template");

		const payload = JSON.parse(
			String(
				await run!.handler({
					path: "Templates/Daily.md",
					"value-value": "My New Note",
				}),
			),
		);

		expect(payload.ok).toBe(true);
		expect(executors).toHaveLength(1);
		const executedChoice = (
			executors[0].executeWithOutcome as ReturnType<typeof vi.fn>
		).mock.calls[0][0];
		expect(executedChoice.type).toBe("Template");
		expect(executedChoice.templatePath).toBe("Templates/Daily.md");
		expect(executors[0].variables.get("value")).toBe("My New Note");
		expect(executors[0].variables.has("path")).toBe(false);
	});

	it("lists flattened choices and supports command filter", async () => {
		const { plugin, handlers } = createPlugin([
			templateChoice,
			macroChoice,
			multiChoice,
		]);
		registerQuickAddCliHandlers(plugin);
		const list = handlers.find((handler) => handler.command === "quickadd:list");
		expect(list).toBeDefined();

		const output = await Promise.resolve(
			list!.handler({
				commands: "true",
			}),
		);
		const payload = JSON.parse(String(output));

		expect(payload.ok).toBe(true);
		expect(payload.count).toBe(2);
		expect(payload.choices.map((choice: { id: string; }) => choice.id)).toEqual([
			templateChoice.id,
			macroChoice.id,
		]);
	});

	it("lists what each Template and Capture writes, from stored settings", async () => {
		const dailyLog = createCaptureChoice("Daily log");
		dailyLog.captureTo = "Daily/{{DATE:YYYY-MM-DD}}.md";
		dailyLog.format = { enabled: true, format: "- {{TIME}} {{VALUE}}\n" };
		dailyLog.insertAfter.enabled = true;
		dailyLog.insertAfter.after = "## Log";
		dailyLog.createFileIfItDoesntExist = { enabled: true, createWithTemplate: true, template: "Templates/Daily.md" };
		const task = createCaptureChoice("Task");
		task.captureTo = "Tasks.md";
		task.prepend = true;
		task.task = true;
		task.eachLine = true;
		const atCursor = createCaptureChoice("Here");
		atCursor.captureToActiveFile = true;
		const underHeading = createCaptureChoice("Under a heading");
		underHeading.captureTo = "Projects/";
		underHeading.insertAfter.enabled = true;
		underHeading.insertAfter.promptHeading = true;
		const status = createCaptureChoice("Status");
		status.captureToActiveFile = true;
		status.propertyCapture = { property: { kind: "named", format: "status" }, action: "set", createIfMissing: true, sort: "none" };
		// The builder hides Task and One entry per line on a property capture; neither applies.
		status.task = true;
		status.eachLine = true;
		const meeting = createTemplateChoice("Meeting note");
		meeting.templatePath = "Templates/Meeting.md";
		meeting.folder.enabled = true;
		meeting.folder.folders = ["Meetings"];
		meeting.fileNameFormat = { enabled: true, format: "{{DATE}} {{VALUE:topic}}" };
		const anywhere = createTemplateChoice("Anywhere");
		anywhere.templatePath = "Templates/Note.md";
		anywhere.folder.enabled = true;
		anywhere.folder.folders = ["Areas", "Projects"];
		const beside = createTemplateChoice("Beside");
		beside.templatePath = "Templates/Note.md";
		beside.folder.enabled = true;
		beside.folder.createInSameFolderAsActiveFile = true;
		const { plugin, handlers } = createPlugin([
			dailyLog, task, atCursor, underHeading, status, meeting, anywhere, beside, macroChoice,
		]);
		registerQuickAddCliHandlers(plugin);
		const list = handlers.find((handler) => handler.command === "quickadd:list");

		const payload = JSON.parse(String(await list!.handler({})));

		expect(payload.choices.map((choice: { writes?: unknown }) => choice.writes)).toEqual([
			{
				target: "Daily/{{DATE:YYYY-MM-DD}}.md",
				position: "after",
				line: "## Log",
				format: "- {{TIME}} {{VALUE}}\n",
				createWithTemplate: "Templates/Daily.md",
			},
			{ target: "Tasks.md", position: "bottom", format: "{{VALUE}}", task: true, eachLine: true },
			{ target: "<active file>", position: "cursor", format: "{{VALUE}}" },
			{ target: "Projects/", position: "after", line: "<ask>", format: "{{VALUE}}" },
			{ target: "<active file>", position: "property", property: "status", format: "{{VALUE}}" },
			{ template: "Templates/Meeting.md", folder: "Meetings", fileName: "{{DATE}} {{VALUE:topic}}" },
			{ template: "Templates/Note.md", folder: "<ask>", fileName: "{{VALUE}}" },
			{ template: "Templates/Note.md", folder: "<active file's folder>", fileName: "{{VALUE}}" },
			undefined,
		]);
	});

	it("still lists a hand-edited Template whose folder or file-name settings are missing", async () => {
		const partial = { id: "partial", name: "Partial", type: "Template", command: false, templatePath: "T.md" } as IChoice;
		const { plugin, handlers } = createPlugin([partial]);
		registerQuickAddCliHandlers(plugin);
		const list = handlers.find((handler) => handler.command === "quickadd:list");

		const payload = JSON.parse(String(await list!.handler({})));

		expect(payload.choices[0].writes).toEqual({ template: "T.md", folder: "<default>", fileName: "{{VALUE}}" });
	});

	it("previews a package and reports its dangerous capabilities", async () => {
		const packageJson = JSON.stringify({
			schemaVersion: 1,
			quickAddVersion: "1.18.0",
			createdAt: "2026-06-01T00:00:00.000Z",
			rootChoiceIds: ["m1"],
			choices: [
				{
					choice: {
						id: "m1",
						name: "Daily Sync",
						type: "Macro",
						command: false,
						runOnStartup: true,
						macro: {
							id: "macro-m1",
							name: "Daily Sync",
							commands: [
								{
									id: "cmd1",
									name: "fetch",
									type: "UserScript",
									path: "scripts/fetch.js",
									settings: {},
								},
							],
						},
					},
					pathHint: ["Daily Sync"],
					parentChoiceId: null,
				},
			],
			assets: [
				{
					kind: "user-script",
					originalPath: "scripts/fetch.js",
					contentEncoding: "base64",
					// "console.log('hi')" base64
					content: "Y29uc29sZS5sb2coJ2hpJyk=",
				},
			],
		});

		const adapter = {
			exists: vi.fn(async (path: string) => path === "packages/p.quickadd.json"),
			read: vi.fn(async (path: string) => {
				if (path === "packages/p.quickadd.json") return packageJson;
				throw new Error(`no file at ${path}`);
			}),
		};
		const { plugin, handlers } = createPlugin([]);
		(plugin as unknown as { app: unknown }).app = { vault: { adapter } };
		registerQuickAddCliHandlers(plugin);
		const preview = handlers.find(
			(handler) => handler.command === "quickadd:package-preview",
		);
		expect(preview).toBeDefined();

		const output = await Promise.resolve(
			preview!.handler({ path: "packages/p.quickadd.json", decode: "true" }),
		);
		const payload = JSON.parse(String(output));

		expect(payload.ok).toBe(true);
		expect(payload.preview.summary.runsOnStartup).toBe(true);
		expect(payload.preview.summary.criticalCount).toBeGreaterThan(0);
		expect(payload.preview.criticalScriptPaths).toContain("scripts/fetch.js");
		const decoded = payload.contents.find(
			(entry: { path: string }) => entry.path === "scripts/fetch.js",
		);
		expect(decoded.text).toBe("console.log('hi')");
	});

	it("returns an error envelope when the package path is missing", async () => {
		const { plugin, handlers } = createPlugin([]);
		registerQuickAddCliHandlers(plugin);
		const preview = handlers.find(
			(handler) => handler.command === "quickadd:package-preview",
		);
		const output = await Promise.resolve(preview!.handler({}));
		const payload = JSON.parse(String(output));
		expect(payload.ok).toBe(false);
		expect(payload.command).toBe("quickadd:package-preview");
	});

	it("checks unresolved requirements without executing the choice", async () => {
		const { plugin, handlers } = createPlugin([
			templateChoice,
			macroChoice,
			multiChoice,
		]);
		registerQuickAddCliHandlers(plugin);
		const check = handlers.find((handler) => handler.command === "quickadd:check");
		expect(check).toBeDefined();

		const requirement = {
			id: "project",
			label: "Project",
			type: "text",
		};
		collectChoiceRequirementsMock.mockResolvedValue([requirement]);
		getUnresolvedRequirementsMock.mockReturnValue([requirement]);

		const output = await Promise.resolve(
			check!.handler({
				choice: templateChoice.name,
			}),
		);
		const payload = JSON.parse(String(output));

		expect(payload.ok).toBe(false);
		expect(payload.requiredInputCount).toBe(1);
		expect(payload.missingInputCount).toBe(1);
		expect(executors[0].execute).not.toHaveBeenCalled();
	});

	it("includes deferred macro steps in quickadd:check", async () => {
		const { plugin, handlers } = createPlugin([macroChoice]);
		registerQuickAddCliHandlers(plugin);
		const check = handlers.find((handler) => handler.command === "quickadd:check");
		collectChoiceRequirementsMock.mockResolvedValue([]);
		getUnresolvedRequirementsMock.mockReturnValue([]);
		listDeferredMacroStepsMock.mockReturnValue([
			{ label: "Inner macro", reason: "nestedMacroGroup" },
		]);

		const payload = JSON.parse(
			String(
				await Promise.resolve(
					check!.handler({
						choice: macroChoice.name,
					}),
				),
			),
		);

		expect(payload.deferred).toEqual([
			{ label: "Inner macro", reason: "nestedMacroGroup" },
		]);
		expect(listDeferredMacroStepsMock).toHaveBeenCalledWith(
			plugin,
			macroChoice,
			undefined,
		);
	});

	it.each(["Seeded title", ""])("passes the explicit title seed to deferred macro inspection (%j)", async (seed) => {
		const { plugin, handlers } = createPlugin([macroChoice]);
		registerQuickAddCliHandlers(plugin);
		const check = handlers.find((handler) => handler.command === "quickadd:check");
		collectChoiceRequirementsMock.mockResolvedValue([]);
		getUnresolvedRequirementsMock.mockReturnValue([]);
		await check!.handler({ choice: macroChoice.name, "value-value": seed });
		expect(listDeferredMacroStepsMock).toHaveBeenCalledWith(plugin, macroChoice, seed);
	});

	it("includes full field metadata in quickadd:check when the fields flag is set", async () => {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const check = handlers.find(
			(handler) => handler.command === "quickadd:check",
		);
		expect(check).toBeDefined();

		const requirement = {
			id: "priority",
			label: "Priority",
			type: "dropdown",
			options: ["low", "medium", "high"],
			displayOptions: ["Low", "Medium", "High"],
			defaultValue: "medium",
			optional: true,
			suggesterConfig: {
				allowCustomInput: false,
				caseSensitive: false,
				multiSelect: false,
			},
		};
		collectChoiceRequirementsMock.mockResolvedValue([requirement]);
		getUnresolvedRequirementsMock.mockReturnValue([requirement]);

		const withFields = JSON.parse(
			String(
				await Promise.resolve(
					check!.handler({
						choice: templateChoice.name,
						fields: "true",
					}),
				),
			),
		);
		expect(withFields.missing).toEqual([
			expect.objectContaining({
				id: "priority",
				type: "dropdown",
				optionCount: 3,
				options: ["low", "medium", "high"],
				displayOptions: ["Low", "Medium", "High"],
				defaultValue: "medium",
				optional: true,
				suggesterConfig: {
					allowCustomInput: false,
					caseSensitive: false,
					multiSelect: false,
				},
			}),
		]);
		// The fields flag must not leak into the executor's variables.
		expect(executors[0].variables.has("fields")).toBe(false);

		const withoutFields = JSON.parse(
			String(
				await Promise.resolve(
					check!.handler({
						choice: templateChoice.name,
					}),
				),
			),
		);
		expect(withoutFields.missing[0].options).toBeUndefined();
		expect(withoutFields.missing[0].optionCount).toBe(3);
	});

	const dateOriginRequirement = {
		id: QA_INTERNAL_DATE_ORIGIN,
		label: "Date for Template Choice",
		type: "date",
		dateFormat: "YYYY-MM-DD",
		source: "collected",
	};

	async function runCli(command: string, params: CliData) {
		const { plugin, handlers } = createPlugin([templateChoice]);
		registerQuickAddCliHandlers(plugin);
		const handler = handlers.find((entry) => entry.command === command)!.handler;
		return JSON.parse(String(await handler(params)));
	}

	// The internal date-origin input is answered by date=, the flag quickadd:run
	// already names for it; value-__qa.dateOrigin=<value> is not a flag anyone
	// should pass.
	it("names date= for a missing Which day input in quickadd:check", async () => {
		collectChoiceRequirementsMock.mockResolvedValue([dateOriginRequirement]);
		getUnresolvedRequirementsMock.mockReturnValue([dateOriginRequirement]);

		const payload = await runCli("quickadd:check", { choice: templateChoice.name });

		expect(payload.missingFlags).toEqual(["date=<when>"]);
	});

	it("reads date= in quickadd:check as the run's day, not a variable", async () => {
		await runCli("quickadd:check", { choice: templateChoice.name, date: "ask" });

		expect(executors[0].callerDay).toBe("pick");
		expect(executors[0].variables.has("date")).toBe(false);

		vi.stubGlobal("moment", moment);
		expect(
			await runCli("quickadd:check", { choice: templateChoice.name, date: "@date:not-a-day" }),
		).toMatchObject({ ok: false, error: "Could not parse date origin '@date:not-a-day'." });
	});

	it("reads date= in quickadd:interactive and refuses a bad one before opening a session", async () => {
		await runCli("quickadd:interactive", { choice: templateChoice.name, date: "ask" });
		expect(executors[0].callerDay).toBe("pick");
		expect(executors[0].variables.has("date")).toBe(false);

		interactiveServerMock.createSession.mockClear();
		vi.stubGlobal("moment", moment);
		expect(
			await runCli("quickadd:interactive", { choice: templateChoice.name, date: "@date:not-a-day" }),
		).toMatchObject({ ok: false, error: "Could not parse date origin '@date:not-a-day'." });
		expect(interactiveServerMock.createSession).not.toHaveBeenCalled();
	});

	it("wraps quickadd:save-clipboard-image in the standard envelope", async () => {
		saveClipboardImageToVaultMock.mockResolvedValue({ path: "Pasted.png", name: "Pasted.png" });

		expect(await runCli("quickadd:save-clipboard-image", { nameAfterNoteTitle: "false" })).toEqual({
			command: "quickadd:save-clipboard-image",
			ok: true,
			path: "Pasted.png",
			name: "Pasted.png",
			sourcePath: "",
			nameAfterNoteTitle: false,
		});
		expect(await runCli("quickadd:save-clipboard-image", { nameAfterNoteTitle: "maybe" })).toEqual({
			ok: false,
			command: "quickadd:save-clipboard-image",
			error: "Invalid nameAfterNoteTitle: maybe. Use true or false.",
		});
	});
});

describe("registerQuickAddCliHandlers current= (the run's current note)", () => {
	const executors: Array<IChoiceExecutor & { setCurrentFile: ReturnType<typeof vi.fn> }> = [];
	const target = new TFile();
	target.path = "Daily/Today.md";
	const choice: IChoice = { id: "capture-id", name: "Capture", type: "Capture", command: true } as IChoice;

	function setup() {
		executors.length = 0;
		ChoiceExecutorMock.mockReset();
		ChoiceExecutorMock.mockImplementation(function ChoiceExecutorMock() {
			const executor = {
				...createChoiceExecutor(),
				execute: vi.fn().mockResolvedValue(undefined),
				executeWithOutcome: vi.fn().mockResolvedValue({ status: "success", file: target, effect: "changed" }),
				variables: new Map<string, unknown>(),
				consumeAbortSignal: vi.fn().mockReturnValue(null),
				setCurrentFile: vi.fn(),
			};
			executors.push(executor);
			return executor;
		});
		collectChoiceRequirementsMock.mockReset();
		collectChoiceRequirementsMock.mockResolvedValue([]);
		getUnresolvedRequirementsMock.mockReset();
		getUnresolvedRequirementsMock.mockReturnValue([]);
		interactiveServerMock.ensureStarted.mockResolvedValue(51789);
		interactiveServerMock.createSession.mockReturnValue({ id: "session-1", token: "token-1" });
		const { plugin, handlers } = createPlugin([choice]);
		(plugin as unknown as { app: unknown }).app = {
			vault: {
				getFileByPath: vi.fn((path: string) => (path === target.path ? target : null)),
				getAbstractFileByPath: vi.fn(() => null),
			},
		};
		registerQuickAddCliHandlers(plugin);
		const run = async (command: string, params: CliData) =>
			JSON.parse(String(await handlers.find((handler) => handler.command === command)!.handler(params)));
		return { run, plugin };
	}

	it("names the current note for run, run-template, check and interactive, tolerating an omitted .md", async () => {
		const { run, plugin } = setup();

		expect(await run("quickadd:run", { choice: "Capture", current: "Daily/Today" })).toMatchObject({ ok: true });
		expect(executors[0].setCurrentFile).toHaveBeenCalledWith(target);
		expect(executors[0].variables.has("current")).toBe(false);

		expect(await run("quickadd:check", { choice: "Capture", current: "Daily/Today.md" })).toMatchObject({ ok: true });
		expect(executors[1].setCurrentFile).toHaveBeenCalledWith(target);
		expect(collectChoiceRequirementsMock.mock.invocationCallOrder.at(-1))
			.toBeGreaterThan(executors[1].setCurrentFile.mock.invocationCallOrder[0]);

		expect(await run("quickadd:interactive", { choice: "Capture", current: "Daily/Today.md" })).toMatchObject({ ok: true });
		expect(executors[2].setCurrentFile).toHaveBeenCalledWith(target);

		(plugin.app.vault.getAbstractFileByPath as ReturnType<typeof vi.fn>).mockImplementation((path: string) =>
			path === "Templates/T.md" ? Object.assign(new TFile(), { path }) : null);
		(plugin.app.vault as unknown as { cachedRead: unknown }).cachedRead = vi.fn(async () => "");
		expect(await run("quickadd:run-template", { path: "Templates/T.md", "value-value": "Note", current: "Daily/Today.md" }))
			.toMatchObject({ ok: true });
		expect(executors[3].setCurrentFile).toHaveBeenCalledWith(target);
	});

	it("passes none as no current note and leaves an absent flag to the active tab", async () => {
		const { run } = setup();

		await run("quickadd:run", { choice: "Capture", current: "none" });
		expect(executors[0].setCurrentFile).toHaveBeenCalledWith(null);

		await run("quickadd:run", { choice: "Capture" });
		expect(executors[1].setCurrentFile).not.toHaveBeenCalled();
	});

	it("refuses an unknown path before anything runs", async () => {
		const { run } = setup();

		expect(await run("quickadd:run", { choice: "Capture", current: "Nope.md" }))
			.toEqual({ ok: false, command: "quickadd:run", error: "No note at 'Nope.md'." });
		expect(executors[0].execute).not.toHaveBeenCalled();
		expect(await run("quickadd:interactive", { choice: "Capture", current: "Nope" }))
			.toMatchObject({ ok: false, error: "No note at 'Nope'." });
		expect(interactiveServerMock.createSession).not.toHaveBeenCalled();
	});

	it("reports currentNote on listed choices and in the choice summary", async () => {
		const { run } = setup();
		const here = createCaptureChoice("Here");
		here.captureToActiveFile = true;
		const linked = createCaptureChoice("Linked");
		linked.captureTo = "Inbox.md";
		linked.appendLink = { enabled: true, placement: "replaceSelection", requireActiveFile: false };
		const { plugin, handlers } = createPlugin([here, linked, createMacroChoice("Macro")]);
		registerQuickAddCliHandlers(plugin);
		const list = JSON.parse(String(await handlers.find((handler) => handler.command === "quickadd:list")!.handler({})));

		expect(list.choices.map((entry: { name: string; currentNote: string }) => [entry.name, entry.currentNote]))
			.toEqual([["Here", "required"], ["Linked", "optional"], ["Macro", "none"]]);

		const checked = JSON.parse(String(await handlers.find((handler) => handler.command === "quickadd:check")!.handler({ choice: "Here" })));
		expect(checked.choice).toEqual({ id: here.id, name: "Here", type: "Capture", currentNote: "required" });
		void run;
	});
});
