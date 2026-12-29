import { multiSelectSeparator, shouldReturnArray } from "src/api/requestInputOptions";
import type { FormAnswer } from "src/interactive/promptProvider";
import { canonicalizeOnePageFileValue, FILE_VARIABLE_PREFIX } from "src/utils/fileSyntax";
import { toWikiLink } from "src/utils/linkWrap";
import type { FieldRequirement } from "./fieldRequirements";
import { optionValuesByLabel } from "./suggesterValueMapping";

/** Writes a form's answers to `variables` as the run stores them. */
export function storeFormAnswers(
	variables: Map<string, unknown>,
	fields: readonly FieldRequirement[],
	answers: Record<string, FormAnswer>,
	picksOf: (id: string) => string[] | undefined = () => undefined,
): void {
	const fieldsById = new Map(fields.map((field) => [field.id, field]));
	for (const [id, answer] of Object.entries(answers)) {
		const field = fieldsById.get(id);
		variables.set(field?.answerKey ?? id, field ? storedAnswer(field, answer, picksOf(id)) : answer);
	}
}

/**
 * A form answer as the run stores it. `picks` are the values chosen in the
 * form's own picker; a remote client sends an array or the joined labels instead.
 */
function storedAnswer(field: FieldRequirement, answer: FormAnswer, picks?: string[]): unknown {
	if (field.id.startsWith(FILE_VARIABLE_PREFIX)) return storedFilePicks(field, answer, picks);
	if (field.suggesterConfig?.multiSelect) return storedOptionPicks(field, answer, picks);
	return answer;
}

/**
 * The suggester stores raw typed text, so a value that is not one of the
 * field's encoded `@file:` picks is typed custom text. Typing the internal
 * `@file:` prefix cannot pass for a pick.
 */
function storedFilePicks(field: FieldRequirement, answer: FormAnswer, picks?: string[]): string | string[] {
	const options = field.options ?? [];
	const multiSelect = field.suggesterConfig?.multiSelect ?? false;
	const labels = optionValuesByLabel(options, field.displayOptions, { trimLabels: true });
	const values = picks
		?? (Array.isArray(answer) ? answer.map(String) : undefined)
		?? (multiSelect
			? splitMultiSelectLabels(String(answer), labels).map((label) => labels.get(label) ?? label)
			: [String(answer)]);
	const stored = orderOnePageFilePicks(values, options, field.suggesterConfig?.allowCustomInput ?? false)
		.map((value) => canonicalizeOnePageFileValue(value, options));
	return multiSelect ? stored : (stored[0] ?? "");
}

function storedOptionPicks(field: FieldRequirement, answer: FormAnswer, picks?: string[]): string | string[] {
	const { options = [], suggesterConfig = {}, source } = field;
	const labels = optionValuesByLabel(options, field.displayOptions, { trimLabels: true });
	const toValue = (label: string) => (options.includes(label) ? label : (labels.get(label.trim()) ?? label));
	const values = picks
		?? (Array.isArray(answer) ? answer.map(String) : splitMultiSelectLabels(String(answer), labels)).map(toValue);
	const allowsCustom = suggesterConfig.allowCustomInput ?? source === "script";
	const kept = values.filter((value) => allowsCustom || options.includes(value));

	if (source === "script" && !shouldReturnArray({ type: "suggester", options: field.options, suggesterConfig })) {
		return kept.join(multiSelectSeparator(field));
	}
	return field.multiEmit === "linklist" ? kept.map(toWikiLink) : kept;
}

/**
 * Reconstructs the picked labels from the ", "-joined suggester string. A split
 * on "," would break quoted-comma options ("a, b, c, d" must give
 * ["a, b", "c, d"]), so the longest known label is consumed at each position and
 * unmatched custom text falls back to a "," split.
 */
export function splitMultiSelectLabels(
	joined: string,
	displayToValue: Map<string, string>,
): string[] {
	const text = joined.trim();
	if (!text) return [];

	// Longest-first so "a, b" wins over a hypothetical shorter "a" prefix.
	const knownLabels = Array.from(displayToValue.keys()).sort(
		(a, b) => b.length - a.length,
	);

	const out: string[] = [];
	let rest = text;
	while (rest.length > 0) {
		const matched = knownLabels.find(
			(label) => rest === label || rest.startsWith(`${label}, `),
		);
		if (!matched) break;
		out.push(matched);
		rest = rest === matched ? "" : rest.slice(matched.length + 2);
	}

	// Remainder is unrecognized (typed custom text or unmatched labels): fall back
	// to a plain comma split so custom-allowed tokens still capture it.
	return [...out, ...rest.split(",").map((piece) => piece.trim()).filter(Boolean)];
}

/**
 * Match MultiSuggester's output contract for structured FILE replies: known
 * options follow source order, then unique custom entries follow reply order.
 */
export function orderOnePageFilePicks(
	rawPicks: string[],
	options: string[],
	allowCustom: boolean,
): string[] {
	const validPicks = new Set(rawPicks.filter((value) => allowCustom || options.includes(value)));
	return [
		...options.filter((value) => validPicks.has(value)),
		...[...validPicks].filter((value) => !options.includes(value)),
	];
}
