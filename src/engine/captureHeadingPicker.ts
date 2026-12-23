import type { App } from "obsidian";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { promptEngineChoice } from "../interactive/engineChoice";
import { routePrompt } from "../interactive/routePrompt";
import invariant from "../utils/invariant";
import { extractHeadingsFromLines } from "../utils/sectionLink";

const PLACEHOLDER = "Choose a heading to insert under";

/**
 * Asks which heading of `content` to capture under. `line` is the heading's
 * line, for the insert-after search, and `heading` its text. With `allowCreate`
 * a heading the note does not have can be typed; without it the search could
 * never match one, so it is not offered.
 */
export async function pickCaptureHeading(
	app: App,
	executor: IChoiceExecutor,
	{ content, choiceName, allowCreate }: { content: string; choiceName: string; allowCreate: boolean },
): Promise<{ line: string; heading: string }> {
	const lines = content.split("\n");
	const headings = extractHeadingsFromLines(lines)
		// Without setext headings: the picked line becomes the insert-after target,
		// and a setext heading's line is its text, so a capture after it would split
		// the heading from its underline. An ATX line always differs from its text
		// by the `#` marker.
		.filter(({ line, heading }) => lines[line].trim() !== heading)
		.map(({ line, heading, level }) => ({
			// Without indentation or a CRLF `\r`: the insert-after search compares
			// each note line with its leading whitespace trimmed, so an indented
			// heading's own line would never match.
			line: lines[line].trimStart().replace(/\r$/, ""),
			heading,
			label: `${"  ".repeat(Math.max(0, level - 1))}${heading}`,
		}));

	const picked = String(
		await routePrompt(executor, {
			remote: (provider) =>
				promptEngineChoice(provider, {
					items: headings.map(({ line, label }) => ({ value: line, title: label })),
					placeholder: PLACEHOLDER,
					allowCustomInput: allowCreate,
					what: "the heading picker",
				}),
			headless: () => {
				throw new ChoiceAbortError(
					`'${choiceName}' needs to ask which heading to capture under, but this run is non-interactive. ` +
						`Turn off "Choose heading when capturing" and set a fixed heading, or re-run with the ui flag.`,
				);
			},
			app: () =>
				InputSuggester.Suggest(
					app,
					headings.map(({ label }) => label),
					headings.map(({ line }) => line),
					{
						allowCustomValue: allowCreate,
						placeholder: PLACEHOLDER,
						emptyStateText: allowCreate
							? "No headings found — type a heading to create"
							: "No headings found in the target note",
						customValueLabel: (value) => `Insert after new line: ${value}`,
					},
				),
		}),
	);
	invariant(picked.length > 0, "No heading selected for capture.");
	return headings.find(({ line }) => line === picked) ?? { line: picked, heading: picked };
}
