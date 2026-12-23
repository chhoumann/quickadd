import { createChoiceExecutor } from "../tests/helpers/createChoiceExecutor";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import { QuickAddApi } from "./quickAddApi";
import { getDateVariableFormat, rememberDateVariableFormat } from "./formatters/helpers/dateTokens";
import type QuickAdd from "./main";
import type { IChoiceExecutor } from "./IChoiceExecutor";
import type IChoice from "./types/choices/IChoice";
import { MacroAbortError } from "./errors/MacroAbortError";
import { promptCancelled } from "./errors/UserCancelError";
import { collectUnhandledRejections } from "../tests/helpers/unhandledRejections";
import { testFormatterRuntime } from "../tests/helpers/formatterRuntime";

vi.mock("./quickAddSettingsTab", () => ({
	DEFAULT_SETTINGS: {},
	QuickAddSettingsTab: class {},
}));

vi.mock("./formatters/completeFormatter", () => ({
	CompleteFormatter: class CompleteFormatterMock {},
}));

describe("QuickAddApi.executeChoice", () => {
	const app = {} as App;
	let plugin: QuickAdd;
	let choiceExecutor: IChoiceExecutor;
	let variables: Map<string, unknown>;
	const choice: IChoice = {
		id: "template",
		name: "My Template",
		type: "Template",
		command: false,
	} as IChoice;

	beforeEach(() => {
		variables = new Map<string, unknown>();
		choiceExecutor = {
			...createChoiceExecutor(),
			execute: vi.fn().mockResolvedValue(undefined),
			variables,
			consumeAbortSignal: vi.fn().mockReturnValue(null),
		};
		plugin = { settings: { choices: [choice] } } as unknown as QuickAdd;
	});

	it("propagates aborts from executed choices", async () => {
		const abortError = new MacroAbortError("Input cancelled by user");
		(choiceExecutor.consumeAbortSignal as ReturnType<typeof vi.fn>).mockReturnValueOnce(abortError);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		variables.set("foo", "bar");
		await expect(api.executeChoice("My Template"))
			.rejects.toBe(abortError);
		expect(choiceExecutor.consumeAbortSignal).toHaveBeenCalledTimes(1);
		expect(variables.size).toBe(0);
	});

	// Buttons in notes call executeChoice without a .catch. Pressing Escape in the
	// choice's prompt must not become an unhandled rejection (Obsidian's dev:errors).
	it("leaves no unhandled rejection when a floated call is cancelled by the user", async () => {
		(choiceExecutor.consumeAbortSignal as ReturnType<typeof vi.fn>).mockReturnValueOnce(
			promptCancelled(),
		);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const unhandled = await collectUnhandledRejections(() => {
			void api.executeChoice("My Template");
		});

		expect(unhandled).toEqual([]);
	});

	it("still rejects with the user's cancellation for a script that awaits it", async () => {
		const cancel = promptCancelled();
		(choiceExecutor.consumeAbortSignal as ReturnType<typeof vi.fn>).mockReturnValueOnce(cancel);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		await expect(api.executeChoice("My Template")).rejects.toBe(cancel);
	});

	it("leaves a floated call's real failure unhandled so it is still reported", async () => {
		const failure = new Error("Template file not found");
		(choiceExecutor.execute as ReturnType<typeof vi.fn>).mockRejectedValueOnce(failure);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const unhandled = await collectUnhandledRejections(() => {
			void api.executeChoice("My Template");
		});

		expect(unhandled).toEqual([failure]);
	});

	it("leaves a floated call's involuntary abort unhandled", async () => {
		const abort = new MacroAbortError("Target file missing");
		(choiceExecutor.consumeAbortSignal as ReturnType<typeof vi.fn>).mockReturnValueOnce(abort);
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));

		const unhandled = await collectUnhandledRejections(() => {
			void api.executeChoice("My Template");
		});

		expect(unhandled).toEqual([abort]);
	});

	it("clears variables and resolves when no abort is signalled", async () => {
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));
		await expect(
			api.executeChoice("My Template", { project: "QA" }),
		).resolves.toBeUndefined();
		expect(choiceExecutor.consumeAbortSignal).toHaveBeenCalledTimes(1);
		expect(variables.size).toBe(0);
	});

	it("forgets the run's VDATE formats with its variables (#645)", async () => {
		const answer = "@date:2024-02-25T12:00:00.000Z";
		(choiceExecutor.execute as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			variables.set("due", answer);
			rememberDateVariableFormat(variables, "due", "DD.MM.YYYY");
		});
		const api = QuickAddApi.GetApi(app, plugin, choiceExecutor, testFormatterRuntime(app, plugin));
		await api.executeChoice("My Template");

		// The next run on this executor picks the same date.
		variables.set("due", answer);
		expect(getDateVariableFormat(variables, "due")).toBeUndefined();
	});
});
