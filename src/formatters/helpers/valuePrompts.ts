import type { App } from "obsidian";
import type { IChoiceExecutor } from "../../IChoiceExecutor";
import type { InputPromptOptions } from "../../types/inputPrompt";
import type { PromptContext } from "../tokenPipeline";
import { buildPromptContextLine, scopeShowsDestination, type PromptScopeKind, type PromptRunContext } from "../promptScope";
import InputPrompt from "../../gui/InputPrompt";
import ListInputPrompt from "../../gui/ListInputPrompt/ListInputPrompt";
import InputSuggester from "../../gui/InputSuggester/inputSuggester";
import GenericSuggester from "../../gui/GenericSuggester/genericSuggester";
import MultiSuggester from "../../gui/MultiSuggester/multiSuggester";
import VDateInputPrompt from "../../gui/VDateInputPrompt/VDateInputPrompt";
import { routePrompt } from "../../interactive/routePrompt";
import { formatterPromptHeadless, formatterRoutingContext } from "./formatterPrompt";
import { defaultDateVariableFormat } from "../../utils/dateTokenCodec";

export interface PromptRuntime {
	app: App;
	executor: IChoiceExecutor | undefined;
	scope: PromptScopeKind;
	runContext: PromptRunContext | undefined;
	buildInputPromptOptions: (context?: PromptContext, line?: string, full?: string) => InputPromptOptions;
}

/** Which choice is asking and where the answer lands, short and in full. */
function contextLines(runtime: PromptRuntime, title: string): { line?: string; full?: string } {
	const showDestination = scopeShowsDestination(runtime.scope);
	return {
		line: buildPromptContextLine(runtime.runContext, title, { showDestination }),
		full: buildPromptContextLine(runtime.runContext, title, { elide: false, showDestination }),
	};
}

/** Asks for the entries of a `{{VALUE:<name>|multi}}`. */
export async function promptForVariableList(
	runtime: PromptRuntime,
	name: string,
	defaultEntries: string[],
	context?: PromptContext,
): Promise<string[]> {
	const title = context?.label ?? name;
	return await routePrompt(formatterRoutingContext(runtime.executor), {
		// To a remote client it is a multi-select without options.
		remote: (provider) =>
			provider.suggesterMulti([], [], {
				placeholder: title,
				allowCustomInput: true,
				preselected: defaultEntries,
			}),
		headless: formatterPromptHeadless(`{{VALUE:${name}}}`),
		app: async () => {
			const { line, full } = contextLines(runtime, title);
			return await ListInputPrompt.Prompt(
				runtime.app,
				title,
				defaultEntries,
				runtime.buildInputPromptOptions(context, line, full),
			);
		},
	});
}

export async function promptForVariable(
	runtime: PromptRuntime,
	header?: string,
	context?: PromptContext,
): Promise<string> {
	return await routePrompt(formatterRoutingContext(runtime.executor), {
		remote: async (provider) => {
			if (context?.type === "VDATE") {
				return await provider.datePrompt(
					context.label ?? header ?? "Enter date",
					{
						defaultValue: context.defaultValue,
						dateFormat:
							context.dateFormat ??
							defaultDateVariableFormat(!!context.withTime),
						// Carry |time/|datetime so the remote client renders a time
						// picker; otherwise the picked time is silently dropped.
						withTime: context.withTime,
					},
				);
			}
			if (context?.inputTypeOverride === "checkbox") {
				return String(
					await provider.suggester(
						["true", "false"],
						["true", "false"],
						context.label ?? header ?? "Choose value",
						false,
					),
				);
			}
			return await provider.inputPrompt(
				context?.label ?? header ?? "Enter value",
				context?.placeholder,
				context?.defaultValue,
			);
		},
		headless: formatterPromptHeadless(
			header ? `{{VALUE:${header}}}` : "a template variable",
		),
		app: async () => {
			// A |label: names the prompt; otherwise the variable name does. The name
			// stays the variable's key either way. The context line adds which choice
			// is asking and where the answer lands.
			const variableTitle = context?.label ?? header ?? "Enter value";
			const { line: namedContextLine, full: namedContextLineFull } = contextLines(runtime, variableTitle);

			if (context?.type === "VDATE") {
				return await VDateInputPrompt.Prompt(
					runtime.app,
					variableTitle,
					context.withTime
						? "Enter a date & time (e.g., 'tomorrow at 3pm', '2025-12-25 14:30')"
						: "Enter a date (e.g., 'tomorrow', 'next friday', '2025-12-25')",
					context.defaultValue,
					context.dateFormat ??
						defaultDateVariableFormat(!!context.withTime),
					{
						optional: context.optional,
						contextLine: namedContextLine,
						contextLineFull: namedContextLineFull,
						draftScopeId: runtime.runContext?.draftScopeId,
					},
					context.withTime,
				);
			}

			// {{VALUE:x|type:checkbox}} renders a forced true/false picker (no
			// free text) so the written `x: true` round-trips as a Checkbox. The
			// |label becomes the picker's title so the user knows which property
			// they are setting.
			if (context?.inputTypeOverride === "checkbox") {
				return await GenericSuggester.Suggest(
					runtime.app,
					["true", "false"],
					["true", "false"],
					context.label ?? header ?? "Choose value",
					undefined,
					context.optional ? { skippable: true } : undefined,
				);
			}

			return await new InputPrompt().factory(context?.inputTypeOverride).Prompt(
				runtime.app,
				variableTitle,
				context?.placeholder ??
					(context?.defaultValue ? context.defaultValue : undefined),
				context?.defaultValue,
				undefined,
				runtime.buildInputPromptOptions(
					context,
					namedContextLine,
					namedContextLineFull,
				),
			);
		},
	});
}

export async function suggestForValue(
	runtime: PromptRuntime,
	suggestedValues: string[],
	allowCustomInput = false,
	context?: {
		placeholder?: string;
		variableKey?: string;
		displayValues?: string[];
		optional?: boolean;
	},
): Promise<string> {
	const displayValues = context?.displayValues ?? suggestedValues;
	return await routePrompt(formatterRoutingContext(runtime.executor), {
		// Formatter tokens resolve to strings; the provider hands back the
		// selected actualItems entry (here always a string) or a custom value.
		remote: async (provider) =>
			String(
				await provider.suggester(
					displayValues,
					suggestedValues,
					context?.placeholder,
					allowCustomInput,
				),
			),
		headless: formatterPromptHeadless(
			context?.variableKey ? `{{VALUE:${context.variableKey}}}` : "a value choice",
		),
		app: async () => {
			if (allowCustomInput) {
				return await InputSuggester.Suggest(
					runtime.app,
					displayValues,
					suggestedValues,
					{
						...(context?.placeholder
							? { placeholder: context.placeholder }
							: {}),
						...(context?.optional ? { skippable: true } : {}),
					},
				);
			}
			return await GenericSuggester.Suggest(
				runtime.app,
				displayValues,
				suggestedValues,
				context?.placeholder,
				undefined,
				context?.optional ? { skippable: true } : undefined,
			);
		},
	});
}

export async function suggestForValueMulti(
	runtime: PromptRuntime,
	suggestedValues: string[],
	allowCustomInput = false,
	context?: {
		placeholder?: string;
		variableKey?: string;
		displayValues?: string[];
		optional?: boolean;
	},
): Promise<string[]> {
	const displayValues = context?.displayValues ?? suggestedValues;
	return await routePrompt(formatterRoutingContext(runtime.executor), {
		remote: (provider) =>
			provider.suggesterMulti(displayValues, suggestedValues, {
				placeholder: context?.placeholder,
				allowCustomInput,
			}),
		headless: formatterPromptHeadless(
			context?.variableKey
				? `{{VALUE:${context.variableKey}}}`
				: "a multi-select value",
		),
		app: () =>
			MultiSuggester.Suggest(
				runtime.app,
				displayValues,
				suggestedValues,
				{
					...(context?.placeholder
						? { placeholder: context.placeholder }
						: {}),
					allowCustomValue: allowCustomInput,
					...(context?.optional ? { skippable: true } : {}),
				},
			),
	});
}
