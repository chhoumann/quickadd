import type { CliData } from "obsidian";
import { ChoiceExecutor } from "../choiceExecutor";
import { createFolderTemplateChoice } from "../engine/runTemplateFromFolder";
import { interactivePromptServer } from "../interactive/interactivePromptServer";
import { RemotePromptProvider } from "../interactive/promptProvider";
import type { ChoiceRuntimePlugin } from "../types/pluginContext";
import { collectChoiceRequirements, getUnresolvedRequirements } from "../preflight/collectChoiceRequirements";
import type IChoice from "../types/choices/IChoice";
import { getTemplateFile } from "../utils/templateFolderUtils";
import { applyInvocationDate } from "../utils/resolveDateOrigin";
import { executeChoice } from "./executeChoice";
import {
	describeChoice, extractVariables, isTruthy, missingFlagFor, missingFlagsFor, resolveChoiceFromParams, resolveCurrentNote,
	RESERVED_INTERACTIVE_PARAMS, RESERVED_RUN_PARAMS, RESERVED_RUN_TEMPLATE_PARAMS,
	setExecutorVariables, toMissingFieldSummary,
} from "./params";

async function runResolvedChoice(
	plugin: ChoiceRuntimePlugin,
	params: CliData,
	choice: IChoice,
	reservedParams: Set<string>,
	verify: boolean,
) {
	const startedAt = Date.now();
	const summary = await describeChoice(plugin, choice);
	if (choice.type === "Multi") {
		return { ok: false, error: "Multi choices are interactive and cannot be run via CLI.", choice: summary };
	}

	const executor = new ChoiceExecutor(plugin.app, plugin);
	const current = resolveCurrentNote(plugin.app, params);
	if (current !== undefined) executor.setCurrentFile(current);
	setExecutorVariables(executor, extractVariables(params, reservedParams));
	if (!applyInvocationDate(executor, params.date)) {
		return { ok: false, error: `Could not parse date origin '${params.date}'.`, choice: summary };
	}
	executor.interactive = isTruthy(params.ui);
	if (!executor.interactive) {
		// Reuse loaded script modules: collecting inputs can execute their top level.
		const requirements = await collectChoiceRequirements(plugin.app, plugin, executor, choice, {
			preloadedUserScripts: executor.preloadedUserScripts,
		});
		const unresolved = getUnresolvedRequirements(requirements, executor.variables);
		if (unresolved.length) {
			return {
				ok: false,
				error: "Missing required inputs for non-interactive CLI run.",
				choice: summary,
				missing: unresolved.map(toMissingFieldSummary),
				missingFlags: missingFlagsFor(unresolved),
			};
		}
	}
	const result = await executeChoice(executor, choice, verify);
	return { ...result, choice: summary, durationMs: Date.now() - startedAt };
}

export function runChoice(plugin: ChoiceRuntimePlugin, params: CliData) {
	return runResolvedChoice(plugin, params, resolveChoiceFromParams(plugin, params),
		RESERVED_RUN_PARAMS, isTruthy(params.verify));
}

export async function runTemplate(plugin: ChoiceRuntimePlugin, params: CliData) {
	const path = typeof params.path === "string" ? params.path.trim() : "";
	if (!path) return { ok: false, error: "Missing template path. Provide path=<vault-path>." };
	const file = getTemplateFile(plugin.app, path);
	if (!file) return { ok: false, error: `No template file found at '${path}'.` };
	const choice = createFolderTemplateChoice(file.path);
	if (!isTruthy(params.ui)) {
		const { value: name } = extractVariables(params, RESERVED_RUN_TEMPLATE_PARAMS);
		if (name == null || String(name).trim().length === 0) {
			return {
				ok: false,
				error: "Missing required inputs for non-interactive CLI run.",
				choice: await describeChoice(plugin, choice),
				missing: [{ id: "value", label: "New note name", type: "text", source: "collected", optionCount: 0 }],
				missingFlags: [missingFlagFor({ id: "value" })],
			};
		}
	}
	return runResolvedChoice(plugin, params, choice, RESERVED_RUN_TEMPLATE_PARAMS, true);
}

export async function runInteractive(plugin: ChoiceRuntimePlugin, params: CliData) {
	const choice = resolveChoiceFromParams(plugin, params);
	const summary = await describeChoice(plugin, choice);
	if (choice.type === "Multi") {
		return { ok: false, error: "Multi choices cannot be run interactively via CLI.", choice: summary };
	}
	const current = resolveCurrentNote(plugin.app, params);
	const executor = new ChoiceExecutor(plugin.app, plugin);
	if (current !== undefined) executor.setCurrentFile(current);
	setExecutorVariables(executor, extractVariables(params, RESERVED_INTERACTIVE_PARAMS));
	// Before the session opens, so a bad date leaves no session behind.
	if (!applyInvocationDate(executor, params.date)) {
		return { ok: false, error: `Could not parse date origin '${params.date}'.`, choice: summary };
	}
	const port = await interactivePromptServer.ensureStarted();
	const { id: sessionId, token } = interactivePromptServer.createSession();
	executor.interactive = true;
	executor.promptProvider = new RemotePromptProvider(sessionId);

	// Return connection details before executing prompts; deliver completion over the server.
	void executeChoice(executor, choice, true).then(
		(result) => interactivePromptServer.finish(sessionId, result.ok
			? { kind: "done", result: { ...result, choice: summary } }
			: { kind: "error", error: result.error }),
	).catch((error: unknown) => interactivePromptServer.finish(sessionId, {
			kind: "error", error: error instanceof Error ? error.message : String(error),
		}),
	);
	return {
		ok: true, choice: summary, host: "127.0.0.1", port, sessionId, token,
		capabilities: ["abort", "outcome-effect"]
	};
}
