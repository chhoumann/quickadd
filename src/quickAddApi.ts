import type { App } from "obsidian";
import type { ChoiceRuntimePlugin } from "./types/pluginContext";
import type { FormatterExecutionRuntime } from "./formatters/formatterRuntime";
import type { IChoiceExecutor } from "./IChoiceExecutor";
import type { ChoiceChain } from "./engine/choiceChain";
import { CompleteFormatter } from "./formatters/completeFormatter";
import { restoreDateVariableFormats, snapshotDateVariableFormats } from "./formatters/helpers/dateTokens";
import { applyTemplateToNote, isMarkdownTemplatePath } from "./engine/applyTemplateToActiveNote";
import { isTemplateInsertMode, templateInsertModes, type TemplateInsertModeId } from "./engine/TemplateInsertEngine";
import { getActiveEditorSelection, getActiveMarkdownEditorView } from "./utils/activeMarkdownEditor";
import { applyInvocationDate } from "./utils/resolveDateOrigin";
import { handledIfCancelled, reportError } from "./utils/errorUtils";
import { getDate } from "./utils/dates";
import type { InputPromptOptions } from "./types/inputPrompt";
import type { ChoiceRef, ChoiceSummary } from "./api/choiceApi";
import { findChoice, importPackage, pickChoice, summarizeChoice } from "./api/choiceApi";
import { PromptApi } from "./api/promptApi";
import {
	requestInputs,
	type RequestInputs,
	type RequestInputsOptions,
} from "./api/requestInputs";
import type { RequestInputSpec } from "./api/requestInputOptions";
import { routePrompt, scriptPromptHeadless } from "./interactive/routePrompt";
import { createAiApi } from "./api/aiApi";
import { createFieldSuggestionsApi } from "./api/fieldSuggestionsApi";

function snapshotVariables(vars: Map<string, unknown>) {
	return {
		entries: Array.from(vars.entries()),
		dateFormats: snapshotDateVariableFormats(vars),
	};
}

function restoreVariables(
	vars: Map<string, unknown>,
	snapshot: ReturnType<typeof snapshotVariables>,
): void {
	vars.clear();
	for (const [key, value] of snapshot.entries) {
		vars.set(key, value);
	}
	restoreDateVariableFormats(vars, snapshot.dateFormats);
}

export class QuickAddApi {
	public static inputPrompt = PromptApi.inputPrompt;
	public static datePrompt = PromptApi.datePrompt;
	public static wideInputPrompt = PromptApi.wideInputPrompt;
	public static yesNoPrompt = PromptApi.yesNoPrompt;
	public static infoDialog = PromptApi.infoDialog;
	public static suggester = PromptApi.suggester;
	public static checkboxPrompt = PromptApi.checkboxPrompt;


	/**
	 * `chain` is the run of the macro whose scripts get this API, so the choices
	 * and `{{MACRO:}}`s they start run inside it. The public `plugin.api` has none.
	 * When `createCallExecutor` is supplied (the cached public `plugin.api`),
	 * self-contained operations run on a fresh executor so overlapping calls
	 * never clobber each other's variables or execution context.
	 */
	public static GetApi(
		app: App,
		plugin: ChoiceRuntimePlugin,
		choiceExecutor: IChoiceExecutor,
		runtime: FormatterExecutionRuntime,
		chain?: ChoiceChain,
		createCallExecutor?: () => IChoiceExecutor,
	) {
		const executorForIsolatedCall = (): IChoiceExecutor => {
			if (!createCallExecutor) return choiceExecutor;
			const callExecutor = createCallExecutor();
			if (choiceExecutor.variables.size > 0) {
				for (const [key, value] of choiceExecutor.variables.entries()) {
					callExecutor.variables.set(key, value);
				}
				restoreDateVariableFormats(
					callExecutor.variables,
					snapshotDateVariableFormats(choiceExecutor.variables),
				);
			}
			return callExecutor;
		};
		const format = async (
			input: string,
			variables?: { [key: string]: unknown; },
			shouldClearVariables = true,
		) => {
			if (shouldClearVariables && createCallExecutor) {
				const callExecutor = executorForIsolatedCall();
				if (variables) {
					Object.keys(variables).forEach((key) => {
						callExecutor.variables.set(key, variables[key]);
					});
				}
				const formatter = new CompleteFormatter(app, plugin, callExecutor, runtime);
				if (chain) formatter.choiceChain = chain;
				return await formatter.formatFileContent(input);
			}

			const snapshot = shouldClearVariables
				? snapshotVariables(choiceExecutor.variables)
				: null;

			if (variables) {
				Object.keys(variables).forEach((key) => {
					choiceExecutor.variables.set(key, variables[key]);
				});
			}

			// Restored on failure too: answers given before a cancelled prompt must
			// not stay behind for the caller's later format calls and Macro steps.
			try {
				const formatter = new CompleteFormatter(app, plugin, choiceExecutor, runtime);
				if (chain) formatter.choiceChain = chain;
				return await formatter.formatFileContent(input);
			} finally {
				if (snapshot) restoreVariables(choiceExecutor.variables, snapshot);
			}
		};
		const executeChoice = async (
			ref: ChoiceRef,
			variables?: Record<string, unknown>,
			options?: { date?: string | Date },
		) => {
			// Report and return rather than throw: a missing choice must not
			// abort the calling macro.
			const choice = findChoice(plugin.settings.choices, ref)?.choice;
			if (!choice) {
				reportError(
					new Error(
						typeof ref === "object" && ref !== null
							? `Choice with id '${String(ref.id)}' not found`
							: `Choice named '${String(ref)}' not found`,
					),
					"API executeChoice error",
				);
				return;
			}

			const callExecutor = executorForIsolatedCall();
			const { callerDay } = callExecutor;
			if (!applyInvocationDate(callExecutor, options?.date)) {
				reportError(
					new Error(`Could not parse date origin '${String(options?.date)}'`),
					"API executeChoice error",
				);
				return;
			}

			if (variables) {
				Object.keys(variables).forEach((key) => {
					callExecutor.variables.set(key, variables[key]);
				});
			}

			// The clear stays on the non-throw path only, deliberately: this
			// executor can be a calling macro's own (params.quickAddApi), so the
			// map holds the CALLER's variables too, and a script that catches a
			// cancelled sub-choice and carries on must not lose them. The cost is
			// the long-standing quirk that variables seeded into a cancelled call
			// linger until the next completed one.
			try {
				await callExecutor.execute(choice, chain);
			} finally {
				// options.date is this call's day, not the calling script's.
				callExecutor.callerDay = callerDay;
			}
			const abort = callExecutor.consumeAbortSignal?.();
			callExecutor.variables.clear();
			restoreDateVariableFormats(callExecutor.variables, new Map());
			if (abort) {
				throw abort;
			}
		};
		return {
			requestInputs: ((inputs: readonly RequestInputSpec<any>[], options?: RequestInputsOptions) =>
				requestInputs(app, choiceExecutor, inputs, options)) as RequestInputs,
			inputPrompt: (
				header: string,
				placeholder?: string,
				value?: string,
				options?: InputPromptOptions,
			) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.inputPrompt(header, placeholder, value),
					headless: scriptPromptHeadless("an input prompt", header),
					app: () => QuickAddApi.inputPrompt(app, header, placeholder, value, options),
				}),
			datePrompt: (
				header: string,
				options?: {
					placeholder?: string;
					defaultValue?: string;
					dateFormat?: string;
				},
			) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.datePrompt(header, options),
					headless: scriptPromptHeadless("a date prompt", header),
					app: () => QuickAddApi.datePrompt(app, header, options),
				}),
			wideInputPrompt: (
				header: string,
				placeholder?: string,
				value?: string,
				options?: InputPromptOptions,
			) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.wideInputPrompt(header, placeholder, value),
					headless: scriptPromptHeadless("a wide input prompt", header),
					app: () => QuickAddApi.wideInputPrompt(app, header, placeholder, value, options),
				}),
			yesNoPrompt: (header: string, text?: string) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.yesNoPrompt(header, text),
					headless: scriptPromptHeadless("a yes/no prompt", header),
					app: () => QuickAddApi.yesNoPrompt(app, header, text),
				}),
			infoDialog: (header: string, text: string[] | string) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.infoDialog(header, text),
					headless: scriptPromptHeadless("an info dialog", header),
					app: () => QuickAddApi.infoDialog(app, header, text),
				}),
			suggester: (
				displayItems:
					| string[]
					| ((value: string, index?: number, arr?: string[]) => string),
				actualItems: string[],
				placeholder?: string,
				allowCustomInput = false,
				options?: { renderItem?: (value: string, el: HTMLElement) => void; },
			) =>
				routePrompt(choiceExecutor, {
					remote: (provider) =>
						provider.suggester(displayItems, actualItems, placeholder, allowCustomInput),
					headless: scriptPromptHeadless("a suggester", placeholder),
					app: () =>
						QuickAddApi.suggester(app, displayItems, actualItems, placeholder, allowCustomInput, options),
				}),
			checkboxPrompt: (
				items: string[],
				selectedItems?: string[],
				header?: string,
			) =>
				routePrompt(choiceExecutor, {
					remote: (provider) => provider.checkboxPrompt(items, selectedItems, header),
					headless: scriptPromptHeadless("a checkbox prompt", header),
					app: () => QuickAddApi.checkboxPrompt(app, items, selectedItems, header),
				}),
			// Still rejects when the user cancels, so an awaiting script stops. But
			// callers often wire this to a button and never catch it, and pressing
			// Escape there must not show up as an error.
			executeChoice: (...args: Parameters<typeof executeChoice>) =>
				handledIfCancelled(executeChoice(...args)),
			getChoice: (ref: ChoiceRef): ChoiceSummary | null => {
				const found = findChoice(plugin.settings.choices, ref);
				return found ? summarizeChoice(found) : null;
			},
			pickChoice: (options?: { placeholder?: string }) =>
				handledIfCancelled(pickChoice(plugin, executorForIsolatedCall(), options)),
			importPackage: (packageJson: string) => importPackage(plugin, packageJson),
			applyTemplateToActiveFile: async (
				templatePath: string,
				options?: { mode?: TemplateInsertModeId },
			) => {
				if (!templatePath) {
					throw new Error(
						"applyTemplateToActiveFile requires a template path.",
					);
				}

				if (!isMarkdownTemplatePath(templatePath)) {
					throw new Error(
						"applyTemplateToActiveFile only supports markdown templates. Canvas and base templates cannot be applied to a markdown note.",
					);
				}

				if (options?.mode !== undefined && !isTemplateInsertMode(options.mode)) {
					throw new Error(
						`Invalid mode '${String(options.mode)}'. Valid modes: ${templateInsertModes
							.map((mode) => mode.id)
							.join(", ")}.`,
					);
				}

				if (createCallExecutor) {
					return await applyTemplateToNote(app, plugin, runtime, {
						templatePath,
						mode: options?.mode,
						choiceExecutor: executorForIsolatedCall(),
						chain,
					});
				}

				const snapshot = snapshotVariables(choiceExecutor.variables);
				try {
					return await applyTemplateToNote(app, plugin, runtime, {
						templatePath,
						mode: options?.mode,
						choiceExecutor,
						chain,
					});
				} finally {
					restoreVariables(choiceExecutor.variables, snapshot);
				}
			},
			format,
			ai: createAiApi(app, choiceExecutor, format),
			utility: {
				getClipboard: async () => {
					return await navigator.clipboard.readText();
				},
				setClipboard: async (text: string) => {
					return await navigator.clipboard.writeText(text);
				},
				getSelection: () => getActiveEditorSelection(app),
				getSelectedText: () => {
					const activeView = getActiveMarkdownEditorView(app);

					if (!activeView) {
						reportError(
							new Error("No active Markdown editor"),
							"Could not get selected text",
						);
						return "";
					}

					if (!activeView.editor.somethingSelected()) {
						reportError(
							new Error("No text selected"),
							"Could not get selected text",
						);
						return "";
					}

					return activeView.editor.getSelection();
				},
			},
			date: {
				now: (format?: string, offset?: number) => {
					return getDate({ format, offset });
				},
				tomorrow: (format?: string) => {
					return getDate({ format, offset: 1 });
				},
				yesterday: (format?: string) => {
					return getDate({ format, offset: -1 });
				},
			},
			fieldSuggestions: createFieldSuggestionsApi(app)
		};
	}
}
