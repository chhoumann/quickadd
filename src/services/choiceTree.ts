import { isMultiChoice } from "../types/choices/choiceGuards";
import { createChoice } from "../types/choices/createChoice";
import type IChoice from "../types/choices/IChoice";
import type IMultiChoice from "../types/choices/IMultiChoice";
import { regenerateIds } from "../utils/macroUtils";
import {
	childChoicesOf,
	hasChildChoices,
	hasUnreadableChildren,
	isChoiceLike,
} from "../utils/choiceUtils";
import { excludeKeys } from "../utils/excludeKeys";
import { deepClone } from "../utils/deepClone";
import {
	stripUserScriptSecretRefsFromChoice,
	type UserScriptSecretSanitizerOptions,
} from "../utils/userScriptSecrets";

// Pure, immutable operations on the choice tree. Nothing here opens a page,
// asks the user or touches the vault; the settings list composes these with
// its prompts in gui/choiceList/choiceUiService.ts.

/**
 * Recursively duplicates a choice, giving the copy and everything in it new ids.
 * A setting the source lacks gets a new choice's default. What a folder or macro
 * holds does not: contents that cannot be read are carried across as they are,
 * so the copy can still be repaired by hand like the original.
 */
export function duplicateChoice(
	choice: IChoice,
	secretSanitizerOptions?: UserScriptSecretSanitizerOptions,
): IChoice {
	const defaults = createChoice(choice.type, `${choice.name} (copy)`);
	const settings = excludeKeys(choice, ["id", "name"]);
	const copyWith = (contents: object) => ({ ...defaults, ...settings, ...contents }) as IChoice;

	if (choice.type === "Multi") {
		const choices = hasChildChoices(choice)
			? choice.choices.filter(isChoiceLike).map((child) => duplicateChoice(child, secretSanitizerOptions))
			: choice.choices;
		return copyWith({ choices });
	}

	if (choice.type === "Macro") {
		const macro = deepClone(choice.macro);
		regenerateIds(macro);
		const copy = copyWith({ macro });
		stripUserScriptSecretRefsFromChoice(copy, secretSanitizerOptions);
		return copy;
	}

	return copyWith({});
}

export function createToggleCommandChoice(choice: IChoice): IChoice {
	return { ...choice, command: !choice.command };
}

/**
 * Move a choice into a target Multi choice at the end of its list.
 * Prevents cycles (cannot move a Multi into itself or any of its descendants).
 * Returns a new choices array (immutable) suitable for Svelte reactivity.
 */
export function moveChoice(
	rootChoices: IChoice[],
	movingId: string,
	targetMultiId: string,
): IChoice[] {
	if (!movingId || !targetMultiId) return rootChoices;

	const movingChoice = findChoiceById(rootChoices, movingId);
	const targetChoice = findChoiceById(rootChoices, targetMultiId);
	if (!movingChoice || !targetChoice || targetChoice.type !== "Multi") {
		return rootChoices;
	}

	// A folder cannot move into itself or anything below it.
	if (findChoiceById([movingChoice], targetMultiId)) return rootChoices;

	const { updated: withoutMoving, removed } = removeChoiceById(rootChoices, movingId);
	if (!removed) return rootChoices;

	return insertIntoMulti(withoutMoving, targetMultiId, removed) ?? rootChoices;
}

/**
 * Move a choice OUT of its folder back to the top level (appended at root).
 * Immutable; returns a new roots array. No-op when the choice is missing or is
 * already at the top level. The counterpart to `moveChoice` (which only moves INTO
 * folders) — gives keyboard/menu users a way out that drag offers only via pointer.
 */
export function moveChoiceToRoot(
	rootChoices: IChoice[],
	movingId: string,
): IChoice[] {
	if (!movingId) return rootChoices;

	if (rootChoices.some((c) => isChoiceLike(c) && c.id === movingId))
		return rootChoices;

	const { updated: withoutMoving, removed } = removeChoiceById(
		rootChoices,
		movingId,
	);
	if (!removed) return rootChoices;

	return [...withoutMoving, removed];
}

/**
 * Find a choice by id anywhere in the tree (recurses into Multi folders), or
 * undefined. Used to resolve the AUTHORITATIVE live choice before an edit: the
 * row passed from a filtered choice list can be a clone of a Multi holding only
 * the children that matched the filter (see ChoiceView.filterChoices), so editing
 * that clone would drop the folder's non-matching children on save.
 */
export function findChoiceById(choices: IChoice[], id: string): IChoice | undefined {
	for (const c of choices) {
		// A list entry can be a hole (`null`, a primitive). Every walker here steps
		// over one, so a single hole cannot break an unrelated edit.
		if (!isChoiceLike(c)) continue;
		if (c.id === id) return c;
		const found = findChoiceById(childChoicesOf(c), id);
		if (found) return found;
	}
	return undefined;
}

/** `choices.map(edit)`, but `choices` itself when no entry changed. */
function mapChoices(choices: IChoice[], edit: (choice: IChoice) => IChoice): IChoice[] {
	const edited = choices.map(edit);
	return edited.some((choice, index) => choice !== choices[index]) ? edited : choices;
}

/**
 * `choice` with `edit` applied to its children, or `choice` itself when they did
 * not change, so untouched branches keep their identity. A folder whose children
 * are unreadable is also returned as it is: rebuilding it would save [] over
 * data that can still be recovered.
 */
function editChildren(choice: IChoice, edit: (children: IChoice[]) => IChoice[]): IChoice {
	if (!isChoiceLike(choice) || !hasChildChoices(choice)) return choice;
	const children = edit(choice.choices);
	return children === choice.choices ? choice : { ...choice, choices: children };
}

export function removeChoiceById(
	choices: IChoice[],
	id: string,
): { updated: IChoice[]; removed?: IChoice } {
	let removed: IChoice | undefined;
	const without = (list: IChoice[]): IChoice[] => {
		const rest = list.filter((choice) => {
			if (!isChoiceLike(choice) || choice.id !== id) return true;
			removed = choice;
			return false;
		});
		return mapChoices(rest.length === list.length ? list : rest, (choice) => editChildren(choice, without));
	};
	return { updated: without(choices), removed };
}

/**
 * Insert `child` at the end of the Multi (folder) with id `targetId`, anywhere
 * in the tree. Returns `undefined` when there is no such folder, or when its
 * children could not be read: writing into it would discard them. Callers fall
 * back to appending at root.
 */
export function insertIntoMulti(
	choices: IChoice[],
	targetId: string,
	child: IChoice,
): IChoice[] | undefined {
	const target = findChoiceById(choices, targetId);
	if (target?.type !== "Multi" || hasUnreadableChildren(target)) return undefined;
	return updateMultiById(choices, targetId, (folder) => ({
		...folder,
		choices: [...childChoicesOf(folder), child],
	}));
}

/**
 * Insert `newChoice` immediately after the choice with id `afterId`, in the SAME
 * parent (root or folder). Returns `undefined` when no such sibling exists, so
 * callers can fall back to a root append. Used by the duplicate action so the
 * copy lands next to its source instead of at the bottom of the root list.
 */
export function insertChoiceAfter(
	choices: IChoice[],
	afterId: string,
	newChoice: IChoice,
): IChoice[] | undefined {
	const insert = (list: IChoice[]): IChoice[] => {
		const index = list.findIndex((choice) => isChoiceLike(choice) && choice.id === afterId);
		if (index === -1) return mapChoices(list, (choice) => editChildren(choice, insert));
		return [...list.slice(0, index + 1), newChoice, ...list.slice(index + 1)];
	};
	const updated = insert(choices);
	return updated === choices ? undefined : updated;
}

/**
 * Add `newChoice` to the tree: appended at root when `targetFolderId` is
 * undefined, otherwise inserted at the end of that folder AND the folder
 * expanded so the new child is visible. Falls back to a root append if the
 * folder no longer exists. Immutable — shared by the top-bar and per-folder
 * add affordances so the insert/expand/fallback behaviour stays in one place.
 */
export function addChoiceToTree(
	choices: IChoice[],
	newChoice: IChoice,
	targetFolderId?: string,
): IChoice[] {
	if (!targetFolderId) return [...choices, newChoice];

	const inserted = insertIntoMulti(choices, targetFolderId, newChoice) ?? [
		...choices,
		newChoice,
	];
	return expandMultiById(inserted, targetFolderId);
}

/**
 * Replace the folder with id `id`, anywhere in the tree, with `patch(folder)`.
 * Reassigning the result into the choices `$state` is what makes the edit
 * reactive: an in-place `folder.<field> = …` isn't tracked until the array has
 * been proxied by a reassignment, so a change made on first render (the plain
 * array mounted from the store) wouldn't show until some later one.
 */
export function updateMultiById(
	choices: IChoice[],
	id: string,
	patch: (folder: IMultiChoice) => IMultiChoice,
): IChoice[] {
	return mapChoices(choices, (choice) =>
		isMultiChoice(choice) && choice.id === id
			? patch(choice)
			: editChildren(choice, (children) => updateMultiById(children, id, patch)),
	);
}

/** Immutably set a Multi (folder)'s `collapsed` flag by id (see updateMultiById). */
export function setMultiCollapsedById(
	choices: IChoice[],
	id: string,
	collapsed: boolean,
): IChoice[] {
	return updateMultiById(choices, id, (mc) => ({ ...mc, collapsed }));
}

function expandMultiById(choices: IChoice[], id: string): IChoice[] {
	return setMultiCollapsedById(choices, id, false);
}

/**
 * Immutably replace a Multi (folder)'s children by id, anywhere in the tree.
 * Used to commit a nested drag/reorder against the AUTHORITATIVE root tree by id —
 * not by mutating a `choice` prop reference, which goes stale within a synchronous
 * cross-zone drag finalize (the root zone reassigns the tree first, so the folder
 * zone's `choice` no longer points at the folder in the live tree -> duplication).
 * CO-DEPENDENT with the DROPPED_INTO_ANOTHER source-strip in ChoiceList.handleSort —
 * the strip alone is insufficient at depth >= 2; both are load-bearing.
 */
export function setFolderChildrenById(
	choices: IChoice[],
	folderId: string,
	children: IChoice[],
): IChoice[] {
	return updateMultiById(choices, folderId, (mc) => ({ ...mc, choices: children }));
}
