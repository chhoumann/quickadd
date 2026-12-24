import type { App } from "obsidian";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import { previewFileName } from "src/formatters/fileNameDisplayFormatter";
import type IChoice from "src/types/choices/IChoice";
import { MacroAbortError } from "src/errors/MacroAbortError";
import type { FormAnswer } from "src/interactive/promptProvider";
import { log } from "src/logger/logManager";
import { toWikiLink } from "src/utils/linkWrap";
import { likelyTargetFolderPath } from "src/utils/previewTargetFolder";
import { collectChoiceRequirements, getUnresolvedRequirements, type PreflightPlugin } from "./collectChoiceRequirements";
import { buildDiscoveryFormPlan, type DiscoveryFormPlan, storeDiscoveryFormAnswers } from "./discoveryFormPlan";
import type { FieldRequirement } from "./fieldRequirements";
import { storedAnswer } from "./formAnswers";
import { OnePageInputModal, type PreviewRow } from "./OnePageInputModal";
import { plannedClocks } from "./plannedClocks";
import { hasActivePreparedChoiceInputs } from "./preparedChoiceInputs";

interface PlannedForm {
	fields: FieldRequirement[];
	/** Set when the form also picks the notes a Template searches for first. */
	discovery: DiscoveryFormPlan | null;
}

/**
 * Asks for everything the choice needs in one form and stores the answers, so
 * the run finds them. Returns whether a form was answered.
 */
export async function runOnePagePreflight(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
): Promise<boolean> {
	try {
		if (hasActivePreparedChoiceInputs(choiceExecutor, choice.id)) return false;
		const form = await planForm(app, plugin, choiceExecutor, choice);
		if (form.fields.length === 0) return false;

		// A remote interactive session collects the batch form through the
		// provider instead of the Obsidian modal. Multi-select FILE answers stay as
		// arrays across this internal boundary so display labels are never parsed.
		const provider = choiceExecutor.promptProvider;
		if (provider) {
			const answers = await provider.requestInputs(form.fields);
			storeAnswers(choiceExecutor.variables, form.fields, answers);
			return true;
		}
		// Nobody is at the window in a non-interactive run. Each prompt then
		// aborts and names the input to pass.
		if (choiceExecutor.interactive === false) return false;

		const modal = new OnePageInputModal(app, form.fields, choiceExecutor.variables, {
			computePreview: (values) => previewRows(app, plugin, choiceExecutor, choice, form.fields, values),
			discoveryForm: form.discovery?.config,
		});
		const answers = await modal.waitForClose;
		const picksOf = (id: string) => modal.fileSelections.get(id) ?? modal.multiSelections.get(id);
		if (!form.discovery) {
			storeAnswers(choiceExecutor.variables, modal.activeRequirements, answers, picksOf);
			return true;
		}
		const answersByField = new Map<string, unknown>();
		storeAnswers(answersByField, modal.activeRequirements, answers, picksOf);
		storeDiscoveryFormAnswers(choiceExecutor, form.discovery, answersByField, modal.discoverySelections);
		return true;
	} catch (error) {
		// Propagate a cancellation or abort so the run stops instead of continuing
		// with the inputs missing. Both the native modal and a remote provider
		// signal dismissal with UserCancelError, a MacroAbortError subclass.
		if (error instanceof MacroAbortError) throw error;
		// Any other error degrades to the sequential runtime prompts. That
		// fallback is safe, but it must not be silent: a regression here would
		// otherwise disable the one-page form for a choice shape with no trace
		// (and if the form was already submitted, the user gets re-asked).
		// Remote runs are exempt: session teardown rejects the pending form with
		// a plain Error, and "falling back to step-by-step prompts" would mislead
		// there - the session error already surfaces to the remote client.
		if (!choiceExecutor.promptProvider) {
			log.logWarning(
				`One-page input failed for choice "${choice.name}"; falling back to step-by-step prompts: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
		return false;
	}
}

/** The fields to show: what the choice needs and does not have, without what only the run can ask. */
async function planForm(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
): Promise<PlannedForm> {
	const discovery = choiceExecutor.promptProvider
		? null
		: await buildDiscoveryFormPlan(app, plugin, choiceExecutor, choice);
	if (discovery) {
		// It holds only what is missing, judged across the whole run. The form hides
		// a run-only field itself, because the picked notes can change which are.
		return { fields: discovery.requirements, discovery };
	}
	const requirements = await collectChoiceRequirements(app, plugin, choiceExecutor, choice, {
		seedCaptureSelectionAsValue: true,
		// The run then uses these modules instead of executing each script's
		// top-level code a second time.
		preloadedUserScripts: choiceExecutor.preloadedUserScripts,
	});
	return {
		fields: getUnresolvedRequirements(requirements, choiceExecutor.variables)
			.filter((field) => !field.runtimeOnly),
		discovery: null,
	};
}

function storeAnswers(
	variables: Map<string, unknown>,
	fields: readonly FieldRequirement[],
	answers: Record<string, FormAnswer>,
	picksOf: (id: string) => string[] | undefined = () => undefined,
): void {
	const fieldsById = new Map(fields.map((field) => [field.id, field]));
	for (const [id, answer] of Object.entries(answers)) {
		const field = fieldsById.get(id);
		variables.set(id, field ? storedAnswer(field, answer, picksOf(id)) : answer);
	}
}

/** The name a Template will give its note with the answers so far. Best-effort: the form works without it. */
async function previewRows(
	app: App,
	plugin: PreflightPlugin,
	choiceExecutor: IChoiceExecutor,
	choice: IChoice,
	fields: readonly FieldRequirement[],
	values: Record<string, unknown>,
): Promise<PreviewRow[]> {
	if (choice.type !== "Template" || !choice.fileNameFormat?.enabled) return [];
	const linkLists = new Set(fields.filter((field) => field.multiEmit === "linklist").map((field) => field.id));
	const answers = Object.fromEntries(Object.entries(values).map(([id, value]) => [
		id,
		linkLists.has(id) && Array.isArray(value) ? value.map((item) => toWikiLink(String(item))) : value,
	]));
	try {
		const clocks = plannedClocks(choice, choiceExecutor, new Map([...choiceExecutor.variables, ...Object.entries(values)]));
		// The file-name preview, since this previews a file name: the content
		// formatter expands `\n` and resolves link tokens that formatFileName
		// leaves literal. {{TEMPLATE:}} resolves as at run time; inline scripts
		// and macros stay literal.
		const { text, diagnostics } = await previewFileName(app, plugin, choice.fileNameFormat.format, {
			// Without a target folder `Notes/{{FOLDER}}/x` would preview
			// `Notes//x`; undefined shows the builder's placeholder until
			// the run decides the folder.
			targetFolderPath: likelyTargetFolderPath(choice.folder),
			answers,
			clocks: clocks === "unknown" ? { now: choiceExecutor.clocks?.now ?? new Date() } : clocks,
		});
		return [{ label: "File name", text, diagnostics }];
	} catch {
		return [];
	}
}
