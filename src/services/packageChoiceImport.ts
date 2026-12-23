import { uuidv4 } from "../utils/uuid";
import { normalizeVaultPathSeparators } from "../utils/pathUtils";
import { resolveTemplatePath } from "../utils/templateFolderUtils";
import type IChoice from "../types/choices/IChoice";
import type IMultiChoice from "../types/choices/IMultiChoice";
import { createChoice } from "../types/choices/createChoice";
import { isMultiChoice, isTemplateChoice } from "../types/choices/choiceGuards";
import { normalizeTemplateChoice } from "../migrations/helpers/normalizeTemplateFileExistsBehavior";
import { fileOpeningFromLegacyFields } from "../migrations/helpers/file-opening-legacy";
import { walkChoiceTree } from "../utils/choiceTraversal";
import { findChoiceById } from "./choiceTree";
import { CommandType } from "../types/macros/commands";
import {
	childChoicesOf,
	clearEmptyFormatFlag,
	hasUnreadableChildren,
	isChoiceLike
} from "../utils/choiceUtils";
import {
	commandListOf,
	isCommandLike,
	isMacroObject,
	macroCommandsValueOf,
} from "../utils/macroUtils";
import { rewriteTemplateIncludes } from "../utils/templateIncludes";
import type { UserScriptSecretSanitizerOptions } from "../utils/userScriptSecrets";
import {
	stripUserScriptSecretRefsFromCommand
} from "../utils/userScriptSecrets";
import { isObjectRecord } from "../utils/isRecord";


/**
 * Bring an imported Template or Capture to the shape the rest of QuickAdd
 * expects. Import runs after the one-time migrations, so it applies their
 * per-choice conversions itself (legacy file-exists and file-opening settings),
 * then fills any setting the package leaves out from the defaults a new choice
 * of that type starts with - older exports and hand-written packages omit
 * settings added since. Values the package sets always win.
 */
export function normalizeImportedChoice(choice: IChoice): void {
	if (isTemplateChoice(choice)) normalizeTemplateChoice(choice);
	if (choice.type === "Capture" || choice.type === "Template") {
		// As migrateFileOpeningSettings does for data.json.
		const legacy = choice as IChoice & { fileOpening?: unknown; openFileInNewTab?: unknown; openFileInMode?: unknown };
		const fromLegacy = legacy.fileOpening ? null : fileOpeningFromLegacyFields(legacy);
		if (fromLegacy) legacy.fileOpening = fromLegacy;
	}
	// New Captures start with these on, but a package that leaves them out has
	// always run with them off.
	const insertAfter = (choice as IChoice & { insertAfter?: unknown }).insertAfter;
	if (choice.type === "Capture" && isObjectRecord(insertAfter)) {
		insertAfter.insertAtEnd ??= false;
		insertAfter.createIfNotFound ??= false;
	}
	const defaults =
		choice.type === "Capture" || choice.type === "Template"
			? createChoice(choice.type, choice.name)
			: undefined;
	if (!defaults) return;
	const target = choice as unknown as Record<string, unknown>;
	for (const [key, value] of Object.entries(defaults)) {
		if (value === undefined) continue;
		const current = target[key];
		if (current === undefined) target[key] = value;
		else if (isObjectRecord(current) && isObjectRecord(value)) target[key] = { ...value, ...current };
	}
	// As loading data.json does: a package exported by 2.29 or earlier can hold
	// a switched-on but empty Capture format or File name.
	clearEmptyFormatFlag(choice);
}

export function remapChoiceTree(
	choice: IChoice,
	idMap: Map<string, string>,
	importableChoiceIds: Set<string>,
	secretSanitizerOptions: UserScriptSecretSanitizerOptions,
): IChoice {
	normalizeImportedChoice(choice);
	const originalId = choice.id;
	const finalId = idMap.get(originalId) ?? originalId;
	choice.id = finalId;
	const isDuplicated = finalId !== originalId;

	if (choice.type === "Macro") {
		// Only object macros can retain a regenerated id when serialized; array macros are command lists.
		if (isDuplicated && isMacroObject(choice.macro)) {
			choice.macro.id = uuidv4();
		}
		// Read array-valued macros as command lists, including their choice and secret references.
		remapCommands(
			macroCommandsValueOf(choice.macro),
			idMap,
			importableChoiceIds,
			isDuplicated,
			secretSanitizerOptions,
		);
	}

	if (choice.type === "Multi") {
		if (Array.isArray(choice.choices)) {
			choice.choices = choice.choices
				// Ignore malformed child entries while retaining importable siblings.
				.filter((child) => isChoiceLike(child) && importableChoiceIds.has(child.id))
				.map((child) =>
					remapChoiceTree(
						child,
						idMap,
						importableChoiceIds,
						secretSanitizerOptions,
					),
				);
		}
	}

	return choice;
}

function remapCommands(
	// `unknown`: raw `macro.commands` / branch values out of an imported package.
	commands: unknown,
	idMap: Map<string, string>,
	importableChoiceIds: Set<string>,
	shouldRegenerateIds: boolean,
	secretSanitizerOptions: UserScriptSecretSanitizerOptions,
): void {
	// Mutates each command in place, so a value we cannot read is simply left
	// alone rather than replaced with the [] we read it as.
	for (const command of commandListOf(commands)) {
		if (!isCommandLike(command)) continue;
		stripUserScriptSecretRefsFromCommand(command, secretSanitizerOptions);

		if (shouldRegenerateIds) {
			command.id = uuidv4();
		}

		switch (command.type) {
			case CommandType.Choice:
				command.choiceId = idMap.get(command.choiceId) ?? command.choiceId;
				break;
			case CommandType.Conditional: {
				remapCommands(
					command.thenCommands,
					idMap,
					importableChoiceIds,
					shouldRegenerateIds,
					secretSanitizerOptions,
				);
				remapCommands(
					command.elseCommands,
					idMap,
					importableChoiceIds,
					shouldRegenerateIds,
					secretSanitizerOptions,
				);
				break;
			}
			case CommandType.NestedChoice: {
				if (command.choice && importableChoiceIds.has(command.choice.id)) {
					command.choice = remapChoiceTree(
						command.choice,
						idMap,
						importableChoiceIds,
						secretSanitizerOptions,
					);
				} else if (isChoiceLike(command.choice)) {
					// An embedded choice has no flat package entry of its own, so
					// normalize its whole tree here (a Multi's children, a Macro's steps).
					walkChoiceTree(command.choice, normalizeImportedChoice);
				}
				break;
			}
			default:
				break;
		}
	}
}

/** Whether `child` sits directly inside the folder `parentId`, wherever that folder is. */
export function isDirectChildOf(
	choices: IChoice[],
	parentId: string,
	childId: string,
): boolean {
	const parent = findChoiceById(choices, parentId);
	return (
		parent !== undefined &&
		childChoicesOf(parent).some(
			(choice) => isChoiceLike(choice) && choice.id === childId,
		)
	);
}

/**
 * Overwriting a folder must not cost the reader what they put in it. Each
 * child the package carries replaces its existing counterpart where it sits,
 * so the reader's order survives; children they skipped, added themselves, or
 * that the package no longer carries stay where they are; children new to the
 * package go last. Nested folders merge the same way, including one the reader
 * had dragged out of this folder: the stray-copy pass detaches it before
 * placement, and `detached` hands what it held back to its incoming copy.
 * Entries that are not choices are carried over untouched, never repaired,
 * and a folder whose children cannot be read at all is left to the
 * wholesale replace. `existing` is undefined when the folder is new to the
 * vault; only detached folders are folded in then.
 */
export function mergeFolderChildren(
	existing: IMultiChoice | undefined,
	incoming: IMultiChoice,
	detached: ReadonlyMap<string, IChoice>,
): void {
	if (!Array.isArray(incoming.choices)) return;
	if (existing && !Array.isArray(existing.choices)) return;
	const pending = new Map<string, IChoice>();
	for (const choice of incoming.choices) {
		if (isChoiceLike(choice)) pending.set(choice.id, choice);
	}
	const merged: IChoice[] = [];
	for (const current of existing?.choices ?? []) {
		const replacement = isChoiceLike(current)
			? pending.get(current.id)
			: undefined;
		if (!replacement) {
			merged.push(current);
			continue;
		}
		if (current.type === "Multi" && replacement.type === "Multi") {
			mergeFolderChildren(current, replacement, detached);
		}
		merged.push(replacement);
		pending.delete(replacement.id);
	}
	for (const replacement of pending.values()) {
		const source = detached.get(replacement.id);
		if (replacement.type === "Multi") {
			mergeFolderChildren(
				source?.type === "Multi" ? source : undefined,
				replacement,
				detached,
			);
		}
		merged.push(replacement);
	}
	incoming.choices = merged;
}

export function replaceChoiceInTree(choices: IChoice[], replacement: IChoice): boolean {
	for (let i = 0; i < choices.length; i++) {
		const current = choices[i];
		if (!isChoiceLike(current)) continue;
		if (current.id === replacement.id) {
			choices.splice(i, 1, replacement);
			return true;
		}
		if (replaceChoiceInTree(childChoicesOf(current), replacement)) {
			return true;
		}
	}
	return false;
}

/** Remove the choice with `id` wherever it sits in the tree; returns it, or undefined when absent. */
export function removeChoiceFromTree(choices: IChoice[], id: string): IChoice | undefined {
	for (let i = 0; i < choices.length; i++) {
		const current = choices[i];
		if (!isChoiceLike(current)) continue;
		if (current.id === id) {
			choices.splice(i, 1);
			return current;
		}
		const removed = removeChoiceFromTree(childChoicesOf(current), id);
		if (removed) return removed;
	}
	return undefined;
}

export function insertUnderParent(
	choices: IChoice[],
	parentId: string,
	child: IChoice,
): boolean {
	for (const choice of choices) {
		if (!isChoiceLike(choice)) continue;
		if (choice.id === parentId && choice.type === "Multi") {
			return upsertChildInMulti(choice, child);
		}
		if (insertUnderParent(childChoicesOf(choice), parentId, child)) {
			return true;
		}
	}
	return false;
}

/**
 * Puts `child` in `parent` in place, replacing a child with the same id where it
 * sits or appending it. Returns false when the parent's existing children could
 * not be read: importing into such a folder would replace whatever data.json
 * still holds under it. Callers fall back to a root append, so the imported
 * choice still lands somewhere.
 */
export function upsertChildInMulti(parent: IMultiChoice, child: IChoice): boolean {
	if (!Array.isArray(parent.choices)) {
		if (hasUnreadableChildren(parent)) return false;
		parent.choices = [];
	}
	const idx = parent.choices.findIndex(
		(choice) => isChoiceLike(choice) && choice.id === child.id,
	);
	if (idx !== -1) {
		parent.choices.splice(idx, 1, child);
	} else {
		parent.choices.push(child);
	}
	return true;
}

export function findMultiByPath(
	rootChoices: IChoice[],
	path: string[],
): IMultiChoice | null {
	if (path.length === 0) return null;
	let currentChoices = rootChoices;
	let currentMulti: IMultiChoice | null = null;

	for (const segment of path) {
		const next = currentChoices.find(
			(choice): choice is IMultiChoice => isMultiChoice(choice) && choice.name === segment,
		);
		if (!next) return null;
		currentMulti = next;
		currentChoices = childChoicesOf(next);
	}

	return currentMulti;
}

export function applyAssetPathOverrides(
	choice: IChoice,
	pathOverrides: Map<string, string>,
): void {
	switch (choice.type) {
		case "Macro":
			applyOverridesToCommands(macroCommandsValueOf(choice.macro), pathOverrides);
			break;
		case "Template":
			choice.templatePath = templatePathReplacement(choice.templatePath, pathOverrides);
			break;
		case "Capture": {
			const creation = choice.createFileIfItDoesntExist;
			if (creation?.template) {
				choice.createFileIfItDoesntExist = {
					...creation,
					template: templatePathReplacement(creation.template, pathOverrides),
				};
			}
			// The format's `{{TEMPLATE:...}}` includes are vault paths too; a
			// bundled include written elsewhere must be followed the same way.
			const format = choice.format;
			if (format && typeof format.format === "string") {
				choice.format = { ...format, format: rewriteTemplateIncludes(format.format, pathOverrides) };
			}
			break;
		}
		case "Multi":
			choice.choices?.forEach((child) => applyAssetPathOverrides(child, pathOverrides));
			break;
	}
}

/** Where an imported template path should point: its bundled asset's destination, else itself. */
function templatePathReplacement(path: string, pathOverrides: Map<string, string>): string {
	return pathOverrides.get(resolveTemplatePath(path)) ?? pathOverrides.get(path) ?? path;
}

/**
 * Where an imported script step should point, or undefined to leave it: its
 * bundled asset's destination, found by the step's own spelling or by its
 * separator-normalized form, else that form itself. A script path is an
 * identity: the loader resolves it with forward slashes only, so
 * `Scripts\\run.js` must not survive import, while leading whitespace names a
 * real vault folder and is never folded into a different asset's path.
 */
function scriptPathReplacement(
	path: string,
	pathOverrides: Map<string, string>,
): string | undefined {
	const identity = normalizeVaultPathSeparators(path);
	const replacement = pathOverrides.get(path) ?? pathOverrides.get(identity) ?? identity;
	return replacement === path ? undefined : replacement;
}

function applyOverridesToCommands(
	commands: unknown,
	pathOverrides: Map<string, string>,
): void {
	for (const command of commandListOf(commands)) {
		if (!isCommandLike(command)) continue;

		switch (command.type) {
			case CommandType.UserScript: {
				const { name, path } = command;
				const replacement = scriptPathReplacement(path, pathOverrides);
				if (!replacement) break;
				// Note-backed scripts use the vault path as their command name
				// (and member selector, `path::member`); keep it in sync when the
				// asset is written to a different destination on import. `.js`
				// scripts use a basename name (!= path), so this leaves them alone.
				if (name === path || name.startsWith(`${path}::`)) {
					command.name = replacement + name.slice(path.length);
				}
				command.path = replacement;
				break;
			}
			case CommandType.Conditional: {
				const { condition } = command;
				if (condition.mode === "script" && condition.scriptPath) {
					const replacement = scriptPathReplacement(condition.scriptPath, pathOverrides);
					if (replacement) command.condition = { ...condition, scriptPath: replacement };
				}
				applyOverridesToCommands(command.thenCommands, pathOverrides);
				applyOverridesToCommands(command.elseCommands, pathOverrides);
				break;
			}
			case CommandType.NestedChoice:
				if (command.choice) applyAssetPathOverrides(command.choice, pathOverrides);
				break;
			default:
				break;
		}
	}
}
