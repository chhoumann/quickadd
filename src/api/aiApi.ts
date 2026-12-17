import type { App } from "obsidian";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { Prompt } from "../ai/AIAssistant";
import { ChunkedPrompt } from "../ai/chunkedPrompt";
import { clearAIRequestLogEntries, getAIRequestLogEntryById, getAIRequestLogEntries, getLastAIRequestLogEntry } from "../ai/requestLog";
import { assertOnlineFeaturesEnabled } from "../ai/onlineFeatures";
import { getModelNames, resolveModelInputOrThrow, type ScriptModelInput } from "../ai/aiHelpers";
import type { OpenAIModelParameters } from "../ai/OpenAIModelParameters";
import type { Model } from "../ai/Provider";
import { resolveProviderApiKey } from "../ai/providerSecrets";
import { estimateTokenCount } from "../ai/tokenEstimator";
import { Agent } from "../ai/tools/Agent";
import type { AgentConfig, QATool, StopCondition, ToolDefinitionInput } from "../ai/tools/aiToolTypes";
import { assertAssignableVariableName } from "../ai/tools/assignableVariable";
import { createVaultTools } from "../ai/tools/builtins/vaultTools";
import { createWorkspaceTools } from "../ai/tools/builtins/workspaceTools";
import { createSystemTools } from "../ai/tools/builtins/systemTools";
import { defineTool, type BuiltinGroupOptions } from "../ai/tools/builtins/shared";
import { settingsStore } from "../settingsStore";
import { log } from "../logger/logManager";

type Format = (text: string, variables?: Record<string, unknown>, clearVariables?: boolean) => Promise<string>;
type PromptSettings = Partial<{
	variableName: string;
	shouldAssignVariables: boolean;
	assignToVariable: string;
	modelOptions: Partial<OpenAIModelParameters>;
	showAssistantMessages: boolean;
	systemPrompt: string;
}>;
let warnedCountTokensDeprecated = false;

export function createAiApi(
	app: App,
	choiceExecutor: IChoiceExecutor,
	format: Format,
	createCallExecutor?: () => IChoiceExecutor,
	formatWithExecutor?: (
		executor: IChoiceExecutor,
		text: string,
		variables?: Record<string, unknown>,
	) => Promise<string>,
) {
	async function promptOptions(model: ScriptModelInput, settings?: PromptSettings) {
		// Before resolving the model, so a disabled run never reports a missing model.
		assertOnlineFeaturesEnabled();
		const { model: resolvedModel, provider } = resolveModelInputOrThrow(model);
		const apiKey = await resolveProviderApiKey(app, provider);
		if (settings?.assignToVariable) assertAssignableVariableName(settings.assignToVariable);
		return {
			model: resolvedModel,
			provider,
			apiKey,
			modelOptions: settings?.modelOptions ?? {},
			outputVariableName: settings?.assignToVariable || settings?.variableName || "output",
			showAssistantMessages: settings?.showAssistantMessages ?? true,
			systemPrompt: settings?.systemPrompt ?? settingsStore.getState().ai.defaultSystemPrompt,
		};
	}

	function finishPrompt(
		targetExecutor: IChoiceExecutor,
		result: Awaited<ReturnType<typeof Prompt>>,
		settings: PromptSettings | undefined,
	) {
		if (settings?.shouldAssignVariables || settings?.assignToVariable) {
			for (const [key, value] of Object.entries(result)) {
				targetExecutor.variables.set(key, value);
			}
		}
		return result;
	}

	function createCallFormat(callExecutor: IChoiceExecutor) {
		return createCallExecutor && formatWithExecutor
			? (text: string, variables?: Record<string, unknown>) =>
				formatWithExecutor(callExecutor, text, variables)
			: (text: string, variables?: Record<string, unknown>) =>
				format(text, variables, false);
	}

	return {
		prompt: async (prompt: string, model: ScriptModelInput, settings?: PromptSettings) => {
			const callExecutor = createCallExecutor ? createCallExecutor() : choiceExecutor;
			const result = await Prompt(
				app,
				{ ...await promptOptions(model, settings), prompt },
				createCallFormat(callExecutor),
			);
			return finishPrompt(callExecutor, result, settings);
		},
		chunkedPrompt: async (
			text: string,
			promptTemplate: string,
			model: ScriptModelInput,
			settings?: PromptSettings & Partial<{
				chunkSeparator: RegExp;
				chunkJoiner: string;
				shouldMerge: boolean;
				maxChunkTokens: number;
			}>,
			existingVariables?: Record<string, unknown>,
		) => {
			const callExecutor = createCallExecutor ? createCallExecutor() : choiceExecutor;
			const callFormat = createCallFormat(callExecutor);
			const result = await ChunkedPrompt(app, {
				...await promptOptions(model, settings),
				text,
				promptTemplate,
				chunkSeparator: settings?.chunkSeparator ?? /\n/,
				resultJoiner: settings?.chunkJoiner ?? "\n",
				shouldMerge: settings?.shouldMerge ?? true,
				maxChunkTokens: settings?.maxChunkTokens,
			}, (input, variables) => callFormat(input, { ...existingVariables, ...variables }));
			return finishPrompt(callExecutor, result, settings);
		},
		getModels: () => {
			return getModelNames();
		},
		getMaxTokens: (modelName: ScriptModelInput) => {
			return resolveModelInputOrThrow(modelName).model.maxTokens;
		},
		estimateTokens(text: string) {
			return estimateTokenCount(text);
		},
		// `model` is accepted for backward compatibility but ignored:
		// QuickAdd no longer bundles model-specific tokenizers, so this is
		// a thin alias for the provider-agnostic estimator.
		countTokens(text: string, _model?: Model | string) {
			if (!warnedCountTokensDeprecated) {
				warnedCountTokensDeprecated = true;
				log.logMessage(
					"quickAddApi.ai.countTokens is deprecated and now returns a provider-agnostic estimate (the model argument is ignored). Use estimateTokens(text) instead.",
				);
			}
			return estimateTokenCount(text);
		},
		getRequestLogs(limit = 10) {
			return getAIRequestLogEntries(limit);
		},
		getRequestLogById(id: string) {
			return getAIRequestLogEntryById(id);
		},
		getLastRequestLog() {
			return getLastAIRequestLogEntry();
		},
		clearRequestLogs() {
			clearAIRequestLogEntries();
		},
		/**
		 * Create a tool-calling Agent. Construct once with model/system/
		 * tools/budget, then run `agent.generate({ prompt })` (text + tools) or
		 * `agent.generate({ prompt, schema })` (structured output).
		 */
		// The prompt is formatted like ai.prompt's, inside the variables of the run.
		agent: (config: AgentConfig): Agent => {
			const callExecutor = createCallExecutor ? createCallExecutor() : choiceExecutor;
			const callFormat = createCallFormat(callExecutor);
			return new Agent(app, callExecutor, config, (input) => callFormat(input));
		},
		/** Declare a tool for an Agent's `tools` map. Pairs a JSON-Schema with a JS handler. */
		tool: (def: ToolDefinitionInput): QATool => defineTool(def),
		/** Stop condition: end the loop once it has taken `n` steps. */
		stepCountIs:
			(n: number): StopCondition =>
				({ stepNumber }) =>
					stepNumber >= n,
		/** Stop condition: end the loop once the named tool has been called. */
		hasToolCall:
			(name: string): StopCondition =>
				({ toolCallNames }) =>
					toolCallNames.includes(name),
		/**
		 * Standard built-in tools, opt-in. Spread a group into an Agent's
		 * `tools` map, e.g. `tools: { ...quickAddApi.ai.tools.vault() }`. Each group
		 * factory accepts { only, exclude, prefix, allowedRoots }. Read tools auto-run;
		 * write tools require confirmation and are path-sanitized + symlink-guarded.
		 */
		tools: {
			vault: (options?: BuiltinGroupOptions) =>
				createVaultTools(app, options),
			workspace: (options?: BuiltinGroupOptions) =>
				createWorkspaceTools(app, options),
			system: (options?: BuiltinGroupOptions) => createSystemTools(options),
		},
	};
}
