import type { App } from "obsidian";
import type { IChoiceExecutor } from "../../IChoiceExecutor";
import GenericInputPrompt from "../../gui/GenericInputPrompt/GenericInputPrompt";
import InputSuggester from "../../gui/InputSuggester/inputSuggester";
import MultiSuggester from "../../gui/MultiSuggester/multiSuggester";
import GenericSuggester from "../../gui/GenericSuggester/genericSuggester";
import { FieldSuggestionParser } from "../../utils/FieldSuggestionParser";
import { collectFieldValuesProcessedDetailed } from "../../utils/FieldValueCollector";
import { FieldValueProcessor } from "../../utils/FieldValueProcessor";
import { resolveActiveNoteFieldDefault } from "../../utils/activeNoteFieldDefault";
import { asLink, findLinkOption, isLinkOptionName, linkOptions, linkText, pickedLink, rankLinkMatches, type LinkOption } from "../../utils/fieldLinks";
import { renderHighlightRanges } from "../../gui/suggesters/utils";
import { buildFileDisplayInfos, FILE_CUSTOM_PREFIX, FILE_PICK_PREFIX, itemWithAlias, type ParsedFileToken } from "../../utils/fileSyntax";
import { log } from "../../logger/logManager";
import { getFileTokenFiles } from "../../utils/vaultQueries";
import { routePrompt } from "../../interactive/routePrompt";
import { formatterPromptHeadless, formatterRoutingContext } from "./formatterPrompt";

interface VaultPromptContext {
	app: App;
	executor: IChoiceExecutor | undefined;
	getSourcePath: () => string | null;
}

export async function suggestForField(
	{ app, executor, getSourcePath }: VaultPromptContext,
	fieldInput: string,
): Promise<string | string[]> {
	const routingContext = formatterRoutingContext(executor);
	const headless = formatterPromptHeadless(`{{FIELD:${fieldInput}}}`);
	// Avoid scanning the vault when a non-interactive run can only abort.
	if (!routingContext.promptProvider && routingContext.interactive === false) {
		await headless();
	}

	// Parse the field input to extract field name and filters. Do NOT warn
	// here: the field replacer in formatter.ts already parses the same token
	// with its warn sink before calling this, so warning again would emit a
	// duplicate notice per malformed FIELD token.
	const { fieldName, filters, multiSelect, label, output } =
		FieldSuggestionParser.parse(fieldInput);
	// `|text` lists and writes each link as the text it shows.
	const asText = output === "text" ? linkText : undefined;

	// Resolve the active-note default before collection but apply it after, so
	// it never enters the collection cache key. `null` means no usable active
	// value (no Markdown active file, or a missing, empty or object property).
	const activeValue =
		filters.defaultFrom === "active"
			? resolveActiveNoteFieldDefault(
					app,
					executor?.triggerContext?.activeFile ?? null,
					fieldName,
				)
			: null;
	const activeDefault = !asText || activeValue === null
		? activeValue
		: Array.isArray(activeValue) ? activeValue.map(asText) : asText(activeValue);

	const { values: collectedValues, hasDefaultValue: literalHasDefault } =
		await collectFieldValuesProcessedDetailed(app, fieldName, filters, asText);

	let values = collectedValues;
	let hasDefaultValue = literalHasDefault;
	// The default shown in the placeholder hint: the active-note value wins
	// over a literal |default: when both are present.
	let effectiveDefault = filters.defaultValue;

	if (!multiSelect && typeof activeDefault === "string") {
		// Promote the active note's scalar value to the top so an empty-query
		// Enter accepts it, matching the existing default-always semantics.
		values = FieldValueProcessor.promoteValueToFront(
			values,
			activeDefault,
			filters.caseSensitive,
		);
		effectiveDefault = activeDefault;
		hasDefaultValue = true;
	} else if (
		!multiSelect &&
		Array.isArray(activeDefault) &&
		activeDefault.length > 0
	) {
		// A list-valued property has no single default; lists apply to |multi
		// only. Log (console-only) so a user expecting a default isn't mystified.
		log.logMessage(
			`{{FIELD:${fieldName}|default-from:active}}: the active note's "${fieldName}" is a list value, which applies only to |multi FIELD prompts, so no default was prefilled.`,
		);
	}

	const title = label ?? `Enter value for ${fieldName}`;
	let placeholder =
		multiSelect && !label ? `Select values for ${fieldName}` : title;
	if (hasDefaultValue && effectiveDefault) {
		// A default that is a link is named by its text, as the list names it.
		placeholder = `${placeholder} (default: ${output ? linkText(effectiveDefault) : effectiveDefault})`;
	}

	if (output === "link") {
		return await suggestFieldLinks({ app, executor, getSourcePath }, {
			values,
			lead: hasDefaultValue ? values[0] : undefined,
			placeholder,
			// Pre-check the active note's value(s), as the plain picker below does.
			preselected: multiSelect && activeDefault !== null ? [activeDefault].flat() : [],
			multiSelect: multiSelect ?? false,
			headless,
		});
	}

	if (multiSelect) {
		// When the vault has no existing values yet, seed the picker with the
		// same smart defaults the single-select no-values fallback surfaces
		// (e.g. To Do / In Progress / Done), so a brand-new {{FIELD:x|multi}}
		// offers starting hints instead of an empty list. Custom values stay
		// enabled so the user can still type anything.
		let multiValues = values;
		if (values.length === 0 && !filters.defaultValue) {
			const smartDefaults = FieldValueProcessor.getSmartDefaults(
				fieldName,
				[],
			);
			if (smartDefaults.length > 0) multiValues = smartDefaults;
		}
		// Pre-check the active note's value(s) (scalar -> one, list -> each).
		// Never [undefined]: activeDefault is null | string | string[].
		// Canonicalize each against the collected suggestions under the dedup
		// case fold, so an active "Done" toggles a collected "done" option
		// instead of adding a duplicate custom row (matching FIELD's
		// case-insensitive dedup).
		const preselected =
			activeDefault === null
				? undefined
				: (Array.isArray(activeDefault)
						? activeDefault
						: [activeDefault]
					).map((v) =>
						FieldValueProcessor.canonicalizeAgainst(
							multiValues,
							v,
							filters.caseSensitive,
						),
					);
		return await routePrompt(routingContext, {
			remote: (provider) =>
				provider.suggesterMulti(multiValues, multiValues, {
					placeholder,
					allowCustomInput: true,
					preselected:
						preselected && preselected.length > 0 ? preselected : undefined,
				}),
			headless,
			app: () =>
				MultiSuggester.Suggest(app, multiValues, multiValues, {
					placeholder,
					allowCustomValue: true,
					...(preselected && preselected.length > 0
						? { preselected }
						: {}),
				}),
		});
	}

	if (values.length === 0) {
		let fallbackPrompt = `No existing values were found in your vault.`;

		if (!filters.defaultValue) {
			const smartDefaults = FieldValueProcessor.getSmartDefaults(
				fieldName,
				[],
			);
			if (smartDefaults.length > 0) {
				fallbackPrompt += `\n\nSuggested values for ${fieldName}: ${smartDefaults.slice(0, 3).join(", ")}`;
			}
		}

		return await routePrompt(routingContext, {
			remote: (provider) => provider.inputPrompt(title, fallbackPrompt),
			headless,
			app: () =>
				GenericInputPrompt.Prompt(
					app,
					title,
					fallbackPrompt,
					undefined,
					undefined,
					{ allowPeek: true, linkSourcePath: getSourcePath() ?? undefined },
				),
		});
	}

	return await routePrompt(routingContext, {
		remote: async (provider) =>
			String(await provider.suggester(values, values, placeholder, true)),
		headless,
		app: () => InputSuggester.Suggest(app, values, values, { placeholder }),
	});
}

/**
 * The `{{FIELD:...|link}}` picker. It opens on the property's existing values,
 * shown by note name, and a typed name also finds every other note in the
 * vault. The answer is the link to write: `[[Name]]` for a name no note has.
 */
async function suggestFieldLinks(
	{ app, executor, getSourcePath }: VaultPromptContext,
	prompt: {
		values: string[];
		lead?: string;
		placeholder: string;
		preselected: string[];
		multiSelect: boolean;
		headless: () => Promise<never>;
	},
): Promise<string | string[]> {
	// The active note's values are options even when a filter leaves the note out.
	const options = linkOptions(app, [...prompt.values, ...prompt.preselected], prompt.lead);
	const routingContext = formatterRoutingContext(executor);
	const link = (answer: string) => answer && pickedLink(app, options, answer, getSourcePath() ?? "");
	// A note ticked in the list and also typed by name is one link.
	const links = (answers: string[]) => [...new Set(answers.map(link))];
	const columns = (listed: readonly LinkOption[]) => ({
		keys: listed.map(({ key }) => key),
		labels: listed.map(({ label }) => label),
		aliases: listed.map(({ aliases }) => [...aliases]),
	});

	if (prompt.multiSelect) {
		// The checklist is the property's values. Other notes are suggested in
		// the custom-value field, so a vault of notes is not a wall of checkboxes.
		const { keys, labels, aliases } = columns(options.filter(({ existing }) => existing));
		const preselected = prompt.preselected.map((value) => findLinkOption(app, options, value)?.key ?? value);
		const multiOptions = {
			placeholder: prompt.placeholder,
			...(preselected.length > 0 ? { preselected } : {}),
		};
		const selected = await routePrompt(routingContext, {
			remote: (provider) =>
				provider.suggesterMulti(labels, keys, {
					...multiOptions,
					allowCustomInput: true,
				}),
			headless: prompt.headless,
			app: () => {
				const picker = new MultiSuggester(app, labels, keys, {
					...multiOptions,
					allowCustomValue: true,
					aliases,
					// An alias is suggested as a name of its own: the field's list has no second line.
					customValueSuggestions: options
						.filter(({ existing }) => !existing)
						.flatMap(({ label, aliases }) => [label, ...aliases]),
				});
				picker.containerEl.addClass("qa-link-picker");
				return picker.waitForClose;
			},
		});
		return links(selected);
	}

	const { keys, labels, aliases } = columns(options);
	const selected = await routePrompt(routingContext, {
		// A remote client filters the list itself, so it gets every note, the
		// property's values first.
		remote: async (provider) =>
			String(
				await provider.suggester(labels, keys, prompt.placeholder, true),
			),
		headless: prompt.headless,
		app: () => {
			const byKey = new Map(options.map((option) => [option.key, option]));
			const picker = new InputSuggester(app, labels, keys, {
				placeholder: prompt.placeholder,
				emptyStateText: "Type a note's name to link to it",
				aliases,
				rank: (query, suggestions) => rankLinkMatches(query, suggestions, byKey),
				renderItem: (key, el, matches) => {
					const option = byKey.get(key);
					renderHighlightRanges(el, option?.label ?? key, matches);
					el.toggleClass("is-unresolved", typeof option?.target === "string");
				},
				valueExists: (typed) => options.some((option) => isLinkOptionName(option, typed)),
				customValueLabel: (typed) => `Link to ${asLink(typed)}`,
				customValueIcon: "link",
			});
			picker.modalEl.addClass("qa-link-picker");
			return picker.promise;
		},
	});
	return link(selected);
}

export async function suggestForFile(
	{ app, executor }: VaultPromptContext,
	parsed: ParsedFileToken,
): Promise<string | string[]> {
	const routingContext = formatterRoutingContext(executor);
	const headless = formatterPromptHeadless(
		`{{FILE}} (pick a file from ${parsed.folderPath})`,
	);
	// Avoid scanning vault files when a non-interactive run can only abort.
	if (!routingContext.promptProvider && routingContext.interactive === false) {
		await headless();
	}

	const files = getFileTokenFiles(app, parsed);

	const placeholder =
		parsed.label ?? `Select a file from ${parsed.folderPath}`;

	// Empty folder (or no match): fall back to free-text so a capture never
	// dead-ends, mirroring suggestForField. A typed value is stored as custom
	// (never resolved to a real file); an empty/skip stays "".
	if (files.length === 0) {
		const description = `No matching files found in "${parsed.folderPath}". Type a value or leave empty.`;
		const typed = await routePrompt(routingContext, {
			remote: (provider) => provider.inputPrompt(placeholder, description),
			headless,
			app: () =>
				GenericInputPrompt.Prompt(
					app,
					placeholder,
					description,
					undefined,
					undefined,
					{ optional: parsed.optional || undefined, allowPeek: true },
				),
		});
		if (parsed.multiSelect) {
			return typed ? [`${FILE_CUSTOM_PREFIX}${typed}`] : [];
		}
		return typed ? `${FILE_CUSTOM_PREFIX}${typed}` : "";
	}

	const infos = buildFileDisplayInfos(
		files,
		(file) => app.metadataCache.getFileCache(file),
	);
	const displayItems = infos.map((info) => info.label);
	const aliases = infos.map((info) => info.aliases);
	const items = files.map((file) => `${FILE_PICK_PREFIX}${file.path}`);

	if (parsed.multiSelect) {
		const result = await routePrompt(routingContext, {
			remote: async (provider) =>
				(
					await provider.suggesterMulti(displayItems, items, {
						placeholder,
						allowCustomInput: parsed.allowCustomInput,
					})
				).map((reply) =>
					// The client matches titles only; a typed alias names its note.
					items.includes(reply)
						? reply
						: (itemWithAlias(items, aliases, reply) ?? reply),
				),
			headless,
			app: () =>
				MultiSuggester.Suggest(app, displayItems, items, {
					placeholder,
					allowCustomValue: parsed.allowCustomInput,
					aliases,
					...(parsed.optional ? { skippable: true } : {}),
				}),
		});
		return result.map((item) =>
			items.includes(item) ? item : `${FILE_CUSTOM_PREFIX}${item}`,
		);
	}

	return await routePrompt(routingContext, {
		remote: async (provider) => {
			const result = String(
				await provider.suggester(
					displayItems,
					items,
					placeholder,
					parsed.allowCustomInput,
				),
			);
			if (!result) return "";
			if (items.includes(result)) return result;
			// The client matches titles only. A typed alias names its note, as in
			// the in-app picker.
			return (
				itemWithAlias(items, aliases, result) ??
				`${FILE_CUSTOM_PREFIX}${result}`
			);
		},
		headless,
		app: async () => {
			if (parsed.allowCustomInput) {
				const basenames = new Set(
					files.map((file) => file.basename.toLowerCase()),
				);
				const displayLabels = new Set(
					[...displayItems, ...aliases.flat()].map((label) =>
						label.toLowerCase(),
					),
				);
				const result = await InputSuggester.Suggest(
					app,
					displayItems,
					items,
					{
						placeholder,
						aliases,
						// Typing a real basename, label or alias (e.g. "Tom", or "tom")
						// should pick that file, not add an indistinguishable custom row.
						valueExists: (typed) =>
							basenames.has(typed.toLowerCase()) ||
							displayLabels.has(typed.toLowerCase()),
						...(parsed.optional ? { skippable: true } : {}),
					},
				);
				if (!result) return ""; // skipped
				// A chosen row returns the encoded item; anything else is a type-in.
				return items.includes(result)
					? result
					: `${FILE_CUSTOM_PREFIX}${result}`;
			}

			const result = await GenericSuggester.Suggest(
				app,
				displayItems,
				items,
				placeholder,
				undefined,
				{ aliases, ...(parsed.optional ? { skippable: true } : {}) },
			);
			return result ?? "";
		},
	});
}
