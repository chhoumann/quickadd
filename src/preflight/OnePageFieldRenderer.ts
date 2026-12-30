import { DropdownComponent, Setting, TextAreaComponent, TextComponent, type App } from "obsidian";
import { FIELD_VARIABLE_PREFIX } from "src/constants";
import { ChipInput } from "src/gui/ChipInput/ChipInput";
import { TextListInput } from "src/gui/ChipInput/TextListInput";
import { attachCalendarToggle, createDatePicker } from "src/gui/date-picker/datePicker";
import { FieldValueInputSuggest } from "src/gui/suggesters/FieldValueInputSuggest";
import { FilePickerInputSuggest, type FilePickerOption } from "src/gui/suggesters/FilePickerInputSuggest";
import { LinkPickerInputSuggest } from "src/gui/suggesters/LinkPickerInputSuggest";
import {
	customSuggesterOption,
	labelsMatch,
	SuggesterInputSuggest,
	type SuggesterOption,
} from "src/gui/suggesters/SuggesterInputSuggest";
import { normalizeDisplayItem } from "src/gui/suggesters/utils";
import { formatISODate, parseNaturalLanguageDate } from "src/utils/dateParser";
import { formatDateAliasInline, getOrderedDateAliases } from "src/utils/dateAliases";
import { settingsStore } from "src/settingsStore";
import { normalizeNumericValue, normalizeSliderValue } from "src/utils/valueSyntax";
import { linkPick } from "src/utils/fieldLinks";
import { fieldLinkOptions, fieldSuggestions } from "src/utils/fieldSuggestions";
import { decodeFileValue } from "src/utils/fileSyntax";
import { basenameWithoutMdOrCanvas } from "src/utils/pathUtils";
import type { FieldRequirement } from "./fieldRequirements";
import { type Pick, Picks } from "./Picks";
import { resolveDropdownInitialValue } from "./suggesterValueMapping";
import { decodeDateToken, encodeDateToken } from "../utils/dateTokenCodec";
import { namesExistingNote } from "src/engine/helpers/captureTargetResolution";

type CompletionInputEvent = Event & { fromCompletion?: boolean };

export interface FieldControl {
	requirement: FieldRequirement;
	elements: HTMLElement[];
	value: string;
	multiSelections?: string[];
	fileSelections?: string[];
	dateParseError: boolean;
	suggesters: Array<{ close(): void; destroy(): void }>;
	dispose: Array<() => void>;
	commitDraft?: () => void;
	validate?: () => string | null;
	/** Shows what a field offers for the answers it depends on, in place. Only a field with `dependsOn` has it. */
	offer?: (offer: FieldOffer) => void;
	/** What tells the offer it shows from another one, or "" while it waits. */
	offers?: string;
}

/** The field as the answers make it, or the label of the first field that has to be answered, if there is one. */
type FieldOffer = { field: FieldRequirement } | { waitsFor: string | undefined };

type SetValue = (value: string) => void;

interface FieldRendererHost {
	controlFor(requirement: FieldRequirement): FieldControl;
	initialValue(id: string): string | undefined;
	publish(control: FieldControl): void;
	answersChanged(): void;
	decorateLabel(requirement: FieldRequirement): string | DocumentFragment;
	attachFreeText(requirement: FieldRequirement, input: HTMLInputElement | HTMLTextAreaElement, container: HTMLElement): void;
}

function labelId(req: FieldRequirement): string {
	// Encoded: an id with a space would read as two references in aria-labelledby.
	return `qa-onepage-label-${encodeURIComponent(req.id)}`;
}

/** The option an optional dropdown offers for leaving its answer empty. */
export const SKIP_EMPTY_LABEL = "Skip (leave empty)";

export class OnePageFieldRenderer {
	constructor(
		private readonly app: App,
		private readonly contentEl: HTMLElement,
		private readonly host: FieldRendererHost,
	) {}

	// The Setting of the field being rendered, so its controls can be named
	// after the label once created.
	private fieldSetting?: Setting;

	private setting(req: FieldRequirement): Setting {
		const setting = new Setting(this.contentEl).setName(this.host.decorateLabel(req));
		setting.nameEl.id = labelId(req);
		if (req.description) setting.setDesc(req.description);
		this.fieldSetting = setting;
		return setting;
	}

	// Name the field's controls after its label, unless they carry their own name.
	private labelControls(req: FieldRequirement): void {
		this.fieldSetting?.controlEl
			.querySelectorAll("input:not([aria-label]), textarea:not([aria-label]), select:not([aria-label])")
			.forEach((el) => el.setAttribute("aria-labelledby", labelId(req)));
		this.fieldSetting = undefined;
	}

	render(req: FieldRequirement) {
		const control = this.host.controlFor(req);
		const setValue: SetValue = (value) => {
			control.value = value;
			this.host.publish(control);
			this.host.answersChanged();
		};
		const provided = this.host.initialValue(req.id) ?? req.defaultValue;
		const starting = provided ?? "";
		control.value = starting;

		switch (req.type) {
			case "number":
				this.renderNumberField(req, starting, setValue);
				break;
			case "slider":
				this.renderSliderField(req, starting, setValue);
				break;
			case "dropdown":
				this.renderDropdownField(req, starting, setValue);
				break;
			case "date":
				this.renderDateField(req, starting, control, setValue);
				break;
			case "field-suggest":
				if (req.picksLink) this.renderLinkPickerField(req, starting, control, setValue);
				else this.renderPropertyValueField(req, starting, control, setValue);
				break;
			case "suggester":
				if (req.suggesterConfig?.multiSelect) this.renderMultiSuggesterField(req, control, setValue);
				else this.renderSuggesterField(req, provided, control, setValue);
				break;
			case "file-picker":
				this.renderFilePickerField(req, starting, control, setValue);
				break;
			default:
				this.renderTextField(req, starting, setValue);
		}

		this.labelControls(req);
		// Initialize stored value for empty inputs to ensure presence
		this.host.publish(control);
	}

	private renderTextField(req: FieldRequirement, starting: string, setValue: SetValue): void {
		const setting = this.setting(req);
		const input = req.type === "textarea"
			? new TextAreaComponent(setting.controlEl)
			: new TextComponent(setting.controlEl);
		input.setPlaceholder(req.placeholder ?? "").setValue(starting).onChange(setValue);
		if (req.type === "textarea") input.inputEl.addClass("qa-onepage-textarea");
		this.host.attachFreeText(req, input.inputEl, setting.controlEl);
	}

	/** A numeric input, so the form rejects non-numeric text like the run's NumberInputPrompt does. */
	private renderNumberField(req: FieldRequirement, starting: string, setValue: SetValue): void {
		const setting = this.setting(req);
		const input = new TextComponent(setting.controlEl);
		input.inputEl.type = "number";
		input.inputEl.inputMode = "decimal";
		if (req.numericConfig?.min !== undefined) {
			input.inputEl.min = String(req.numericConfig.min);
		}
		if (req.numericConfig?.max !== undefined) {
			input.inputEl.max = String(req.numericConfig.max);
		}
		input.inputEl.step =
			req.numericConfig?.step !== undefined
				? String(req.numericConfig.step)
				: "any";
		const normalizedStarting = req.numericConfig
			? normalizeNumericValue(starting, req.numericConfig)
			: starting;
		input
			.setPlaceholder(req.placeholder ?? "")
			.setValue(normalizedStarting)
			.onChange((v) => setValue(req.numericConfig ? normalizeNumericValue(v, req.numericConfig) : v));
		setValue(normalizedStarting);
	}

	private renderSliderField(req: FieldRequirement, starting: string, setValue: SetValue): void {
		const setting = this.setting(req);
		setting.controlEl.parentElement?.addClass(
			"qa-onepage-slider-setting",
		);
		const sliderConfig = req.sliderConfig ?? { min: 0, max: 100, step: 1 };
		const isOptionalBlank = req.optional && starting === "";
		const initial = normalizeSliderValue(starting, sliderConfig);
		const container = setting.controlEl.createDiv({
			cls: "qa-onepage-slider",
		});
		const range = container.createEl("input");
		range.type = "range";
		range.min = String(sliderConfig.min);
		range.max = String(sliderConfig.max);
		range.step = String(sliderConfig.step);
		range.value = initial;
		const input = new TextComponent(container);
		input.inputEl.type = "number";
		input.inputEl.inputMode = "decimal";
		input.inputEl.min = String(sliderConfig.min);
		input.inputEl.max = String(sliderConfig.max);
		input.inputEl.step = String(sliderConfig.step);
		input.setValue(isOptionalBlank ? "" : initial);
		setValue(isOptionalBlank ? "" : initial);

		range.addEventListener("input", () => {
			input.inputEl.value = range.value;
			setValue(range.value);
		});
		input.onChange((value) => {
			if (value === "" && req.optional) {
				setValue("");
				return;
			}
			const normalized = normalizeNumericValue(value, sliderConfig);
			if (normalized === "") return;
			range.value = normalized;
			input.inputEl.value = normalized;
			setValue(normalized);
		});
	}

	private renderDropdownField(req: FieldRequirement, starting: string, setValue: SetValue): void {
		const setting = this.setting(req);
		const dropdown = new DropdownComponent(setting.controlEl);
		const options = req.options ?? [];
		const displayOptions = req.displayOptions ?? options;
		if (options.length > 0) {
			// Optional dropdowns offer an explicit skip entry, but the
			// first real option stays preselected: adding |optional must
			// not silently change what an untouched submit yields.
			if (req.optional) {
				dropdown.addOption("", SKIP_EMPTY_LABEL);
			}
			options.forEach((opt, index) => {
				const display = displayOptions[index] ?? opt;
				dropdown.addOption(opt, display);
			});
			const selectedValue = resolveDropdownInitialValue(starting, options);
			dropdown.setValue(selectedValue);
			setValue(selectedValue);
			dropdown.onChange(setValue);
		} else {
			dropdown.setDisabled(true);
			const note = setting.controlEl.createDiv({
				text: req.placeholder || "No options available",
			});
			note.addClass("qa-onepage-dropdown-note");
		}
	}

	private renderDateField(req: FieldRequirement, starting: string, control: FieldControl, setValue: SetValue): void {
		const setting = this.setting(req);
		// The input, calendar, and parsed preview do not fit beside the
		// label the way a lone text box does, so this row stacks.
		setting.settingEl.addClass("qa-onepage-date-setting");
		const container = setting.controlEl.createDiv({
			cls: "qa-date-input",
		});
		const field = container.createDiv({ cls: "qa-date-field" });
		const input = new TextComponent(field);
		const placeholder =
			"Enter a date (e.g., 'today', 'next friday', '2025-12-25')";

		const formatIsoForDisplay = (iso: string) =>
			(req.dateFormat && formatISODate(iso, req.dateFormat)) || iso.slice(0, 10);
		const selectedIso = decodeDateToken(starting) ?? undefined;
		const displayValue = selectedIso === undefined ? starting : formatIsoForDisplay(selectedIso);

		input.setPlaceholder(placeholder).setValue(displayValue);

		const preview = container.createDiv();
		preview.addClass("qa-date-preview-text");

		const pickerContainer = container.createDiv({
			cls: "qa-date-picker-container",
		});
		const datePicker = createDatePicker({
			container: pickerContainer,
			initialIso: selectedIso,
			withTime: req.withTime === true,
			onSelect: (iso) => {
				if (iso) applyPickerSelection(iso);
				else clearPickerSelection();
			},
		});

		control.dispose.push(() => datePicker.destroy());
		control.dispose.push(attachCalendarToggle(field, pickerContainer));

		this.renderDateAliases(container);

		const renderPreview = (text: string, isError: boolean) => {
			preview.setText(text);
			preview.toggleClass("is-error", isError);
		};

		const syncSelection = (iso?: string) => {
			datePicker.setSelectedIso(iso);
		};

		const applyPickerSelection = (iso: string) => {
			control.dateParseError = false;
			const display = formatIsoForDisplay(iso);
			input.inputEl.value = display;
			setValue(encodeDateToken(iso));
			renderPreview(display, false);
			syncSelection(iso);
		};

		const clearPickerSelection = () => {
			input.inputEl.value = "";
			updatePreview("");
		};

		const parseAndPublish = (value: string) => {
			const parsed = parseNaturalLanguageDate(value, req.dateFormat);
			const iso = parsed.isValid ? parsed.isoString : undefined;
			control.dateParseError = !iso;
			setValue(iso ? encodeDateToken(iso) : "");
			syncSelection(iso);
			renderPreview(
				iso ? (parsed.formatted ?? formatIsoForDisplay(iso)) : (parsed.error || "Unable to parse date"),
				!iso,
			);
		};

		const updatePreview = (val: string) => {
			const inputVal = (val ?? "").trim();
			// Clearing an optional date must not resurrect its default.
			if (!inputVal && req.defaultValue && !req.optional) {
				parseAndPublish(req.defaultValue);
				return;
			}
			if (!inputVal) {
				control.dateParseError = false;
				setValue("");
				syncSelection();
				renderPreview(req.optional ? "Will be left empty" : "Preview will appear here", false);
				return;
			}
			const pickedIso = decodeDateToken(inputVal);
			if (pickedIso !== null) {
				const iso = pickedIso.trim();
				if (iso) {
					applyPickerSelection(iso);
					return;
				}
			}
			parseAndPublish(inputVal);
		};

		input.onChange((v) => updatePreview(v));

		if (selectedIso) {
			applyPickerSelection(selectedIso);
		} else {
			updatePreview(displayValue);
		}
	}

	private renderDateAliases(container: HTMLElement): void {
		const { dateAliases } = settingsStore.getState();
		const count = getOrderedDateAliases(dateAliases).length;
		if (count === 0) return;
		const details = container.createEl("details", { cls: "qa-date-alias-details" });
		details.createEl("summary", { cls: "qa-date-alias-summary", text: `Aliases (${count})` });
		details.createDiv({ cls: "qa-date-alias-list", text: formatDateAliasInline(dateAliases) });
	}

	private renderPropertyValueField(req: FieldRequirement, starting: string, control: FieldControl, setValue: SetValue): void {
		const setting = this.setting(req);
		const input = new TextComponent(setting.controlEl);
		input
			.setPlaceholder(req.placeholder ?? "")
			.setValue(starting)
			.onChange((v) => setValue(v));
		let suggester: FieldValueInputSuggest | undefined;
		const suggestFrom = (field: FieldRequirement) => {
			suggester?.destroy();
			try {
				suggester = new FieldValueInputSuggest(this.app, input.inputEl, specifierOf(field));
			} catch {
				// Non-fatal; leave as plain input if suggester fails
			}
		};
		suggestFrom(req);
		control.suggesters.push({ close: () => suggester?.close(), destroy: () => suggester?.destroy() });
		if (!req.dependsOn) return;

		const picks = new Picks<Pick>(false);
		// Clearing the text is an answer of the user's own too.
		input.inputEl.addEventListener("input", (event) => {
			const { value } = input.inputEl;
			picks.choose({ value, label: value, isCustom: !(event as CompletionInputEvent).fromCompletion });
		});
		this.followAnswers(control, input, req.placeholder ?? "", picks, (field) => {
			if (field) suggestFrom(field);
			input.setValue(picks.current[0]?.value ?? field?.defaultValue ?? "");
			setValue(input.inputEl.value);
		});
	}

	private renderLinkPickerField(req: FieldRequirement, starting: string, control: FieldControl, setValue: SetValue): void {
		const placeholder = "Search notes...";
		const { input, showPicks } = this.pickerRow(req, placeholder, `Choose note for ${req.label}`);
		let field = req;
		// Once the user removes what is picked, the default does not take its place.
		let startsWithDefault = true;
		const picks = new Picks<Pick>(false);
		const show = (pick: Pick | undefined) => {
			setValue(pick?.value ?? "");
			showPicks(pick ? [{ label: pick.label, title: pick.value, remove: () => {
				picks.remove(pick);
				startsWithDefault = false;
				show(undefined);
			} }] : []);
		};
		const suggester = new LinkPickerInputSuggest(
			this.app,
			input.inputEl,
			async () => fieldLinkOptions(this.app, await fieldSuggestions(this.app, specifierOf(field), this.app.workspace.getActiveFile())),
			(pick) => {
				picks.choose(pick);
				show(pick);
			},
		);
		control.suggesters.push(suggester);
		show(starting ? linkPick(this.app, starting) : undefined);
		if (!req.dependsOn) return;

		this.followAnswers(control, input, placeholder, picks, (offered) => {
			input.setValue("");
			if (offered) {
				field = offered;
				suggester.reload();
			}
			show(picks.current[0] ?? (startsWithDefault && offered?.defaultValue ? linkPick(this.app, offered.defaultValue) : undefined));
		});
	}

	/** Has a field that depends on other answers offer what they make it. `show` gets that field, or nothing while it waits. */
	private followAnswers(
		control: FieldControl,
		input: TextComponent,
		placeholder: string,
		picks: Picks<Pick>,
		show: (field: FieldRequirement | undefined) => void,
	): void {
		control.offer = (offer) => {
			const field = "field" in offer ? offer.field : undefined;
			input.setDisabled(!field).setPlaceholder("field" in offer ? placeholder : waitingHint(offer.waitsFor));
			picks.offer(field?.options ?? [], field !== undefined && takesCustomPick(field));
			show(field);
		};
	}

	/** A picker's search box, with its picks shown as chips above it. */
	private pickerRow(req: FieldRequirement, placeholder: string, name: string) {
		const setting = this.setting(req);
		setting.settingEl.addClass("qa-onepage-file-picker-setting");
		const container = setting.controlEl.createDiv({ cls: "qa-onepage-file-picker" });
		const selectionEl = container.createDiv({ cls: "qa-onepage-file-picker__selection" });
		selectionEl.setAttribute("aria-live", "polite");
		const input = new TextComponent(container).setPlaceholder(placeholder);
		input.inputEl.addClass("qa-onepage-file-picker__input");
		input.inputEl.setAttribute("aria-label", name);
		const showPicks = (picks: PickChip[]) => renderChips(selectionEl, picks, () => input.inputEl.focus());
		return { input, showPicks };
	}

	/**
	 * Whether a typed name or path names a note the field's notes ("scope") or
	 * the vault ("vault") already has. `CaptureTarget` asks the same question of
	 * the name it is given, so the form and the run agree.
	 */
	private noteNameExists(within: "scope" | "vault", paths: string[]): (value: string) => boolean {
		const notePaths = within === "vault" ? this.app.vault.getMarkdownFiles().map((file) => file.path) : paths;
		const names = new Set(notePaths.map((path) => basenameWithoutMdOrCanvas(path).toLowerCase()));
		const pathExists = within === "vault"
			? (path: string) => !!this.app.vault.getAbstractFileByPath(path)
			: undefined;
		return (value) => namesExistingNote(value, names, pathExists);
	}

	private renderSuggesterField(
		req: FieldRequirement,
		starting: string | undefined,
		control: FieldControl,
		setValue: SetValue,
	): void {
		const setting = this.setting(req);
		const options = suggesterOptions(req);
		const allowCustomInput = req.suggesterConfig?.allowCustomInput ?? true;
		const caseSensitive = req.suggesterConfig?.caseSensitive ?? false;
		const input = new TextComponent(setting.controlEl);
		input.setPlaceholder(req.placeholder ?? "Type to search...");

		const startingOption = starting !== undefined ? options.find((option) => option.value === starting) : undefined;
		const initialText = starting ?? "";
		input.setValue(startingOption?.label ?? initialText);

		if (allowCustomInput) {
			setValue(startingOption?.value ?? initialText);
			input.inputEl.addEventListener("input", (event) => {
				if ((event as CompletionInputEvent).fromCompletion) return;
				setValue(input.inputEl.value);
			});
			if (options.length === 0) return;
			control.suggesters.push(new SuggesterInputSuggest(this.app, input.inputEl, {
				getOptions: () => options,
				onSelect: (option) => setValue(option.value),
				caseSensitive,
				renderOption: req.renderOption,
			}));
			return;
		}

		let pickedOption: SuggesterOption | undefined = startingOption;
		let unmatched = false;
		const matchTypedOption = (text: string) => {
			pickedOption = text ? options.find((option) => labelsMatch(option.label, text, caseSensitive)) : undefined;
			unmatched = text !== "" && !pickedOption;
			setValue(pickedOption?.value ?? "");
		};
		if (startingOption) setValue(startingOption.value);
		else matchTypedOption(initialText);

		input.inputEl.addEventListener("input", (event) => {
			if ((event as CompletionInputEvent).fromCompletion) return;
			matchTypedOption(input.inputEl.value);
		});
		control.validate = () =>
			unmatched || (!req.optional && !pickedOption)
				? `QuickAdd: Choose an option for "${req.label}".`
				: null;
		if (options.length === 0) return;
		control.suggesters.push(new SuggesterInputSuggest(this.app, input.inputEl, {
			getOptions: () => options,
			onSelect: (option) => {
				pickedOption = option;
				unmatched = false;
				setValue(option.value);
			},
			caseSensitive,
			renderOption: req.renderOption,
		}));
	}

	private renderMultiSuggesterField(
		req: FieldRequirement,
		control: FieldControl,
		setValue: SetValue,
	): void {
		const setting = this.setting(req);
		setting.settingEl.addClass("qa-chip-input-setting");
		const options = suggesterOptions(req);
		const allowCustomInput = req.suggesterConfig?.allowCustomInput ?? true;
		const caseSensitive = req.suggesterConfig?.caseSensitive ?? false;
		const separator = req.suggesterConfig?.separator ?? ", ";
		const publish = (values: string[]) => {
			control.multiSelections = values;
			setValue(values.join(separator));
		};

		const seeds = resolveSeededMultiPicks(
			this.host.initialValue(req.id) ?? req.defaultValues ?? req.defaultValue,
			options,
			{ allowCustomInput, caseSensitive, separator },
		);
		if (options.length === 0 && allowCustomInput) {
			const list = new TextListInput(setting.controlEl, {
				entries: seeds.map((seed) => seed.value),
				placeholder: req.placeholder,
				isSame: (a, b) => labelsMatch(a, b, caseSensitive),
				onChange: (entries) => publish([...entries]),
			});
			this.host.attachFreeText(req, list.input.inputEl, setting.controlEl);
			control.commitDraft = () => {
				list.addText();
				// Its entries are the answer, not the text of the box that Peek stores. They did not
				// change here, and Submit would wait without end for fields that follow a change.
				this.host.publish(control);
			};
			publish([...list.chips]);
			return;
		}

		let suggester: SuggesterInputSuggest | undefined;
		const picks = new ChipInput<SuggesterOption>(setting.controlEl, {
			chips: seeds.filter((seed, index) => seeds.findIndex((other) => isSamePick(other, seed, caseSensitive)) === index),
			placeholder: req.placeholder ?? (allowCustomInput ? "Search or type to add..." : "Search and select..."),
			label: (option) => option.label,
			onChange: (chips) => publish(chips.map((option) => option.value)),
			onRemove: () => suggester?.refresh(),
		});
		const inputEl = picks.input.inputEl;
		const isSelected = (option: SuggesterOption) => picks.chips.some((pick) => isSamePick(pick, option, caseSensitive));
		const add = (option: SuggesterOption) => {
			if (!isSelected(option)) picks.add(option);
		};

		suggester = new SuggesterInputSuggest(this.app, inputEl, {
			getOptions: () => options,
			onSelect: add,
			caseSensitive,
			multiSelect: true,
			allowCustomInput,
			isSelected,
			renderOption: req.renderOption,
		});
		control.suggesters.push(suggester);

		control.commitDraft = () => {
			const text = inputEl.value.trim();
			if (!text) return;
			const option =
				options.find((candidate) => !isSelected(candidate) && labelsMatch(candidate.label, text, caseSensitive)) ??
				options.find((candidate) => labelsMatch(candidate.label, text, caseSensitive));
			if (!option && !allowCustomInput) return;
			add(option ?? customSuggesterOption(text));
			inputEl.value = "";
		};

		publish(picks.chips.map((option) => option.value));
	}

	private renderFilePickerField(req: FieldRequirement, starting: string, control: FieldControl, setValue: SetValue): void {
		const multiSelect = req.suggesterConfig?.multiSelect ?? false;
		const placeholder = req.placeholder ?? (multiSelect ? "Search and add files..." : "Search files...");
		const nameOf = (field: FieldRequirement) => `${multiSelect ? "Add files" : "Choose file"} for ${field.label}`;
		const { input, showPicks } = this.pickerRow(req, placeholder, nameOf(req));

		let field = req;
		let options = filePickerOptions(field);
		const customOptions = new Map<string, FilePickerOption>();
		const allOptions = () => [...options, ...(takesCustomPick(field) ? customOptions.values() : [])];
		const picks = new Picks<FilePickerOption>(multiSelect);
		picks.offer(field.options ?? [], takesCustomPick(field));
		const customOption = (value: string): FilePickerOption => {
			const option = customOptions.get(value) ?? {
				value,
				label: value,
				path: field.newNoteName ? "New note" : "Custom value",
				isCustom: true,
			};
			customOptions.set(value, option);
			return option;
		};

		// Only a provided value starts picked. The first file is not picked for
		// the user: an untouched Submit would capture into a note they never
		// chose, so a required picker blocks Submit until it has a pick.
		const startingOption = options.find((option) => option.value === starting);
		if (startingOption) {
			picks.choose(startingOption);
		} else if (starting && takesCustomPick(field)) {
			const decoded = decodeFileValue(starting);
			picks.choose(customOption(decoded.kind === "custom" ? decoded.text : starting));
		}

		const pickedOptions = () => {
			const values = new Set(picks.current.map(({ value }) => value));
			return allOptions().filter(({ value }) => values.has(value));
		};
		const sync = () => {
			const picked = pickedOptions();
			control.fileSelections = picked.map((option) => option.value);
			setValue(multiSelect ? control.fileSelections.join(", ") : (control.fileSelections[0] ?? ""));
			showPicks(picked.map((option) => ({ label: option.label, title: option.path, remove: () => remove(option) })));
		};
		const remove = (option: FilePickerOption) => {
			picks.remove(option);
			sync();
		};

		input.inputEl.addEventListener("keydown", (event) => {
			if (event.key !== "Backspace" || input.inputEl.value !== "") return;
			const last = pickedOptions().at(-1);
			if (!last) return;
			event.preventDefault();
			remove(last);
		});

		let suggester: FilePickerInputSuggest | undefined;
		try {
			suggester = new FilePickerInputSuggest(
				this.app,
				input.inputEl,
				allOptions,
				(value) => picks.current.some((pick) => pick.value === value),
				(option) => {
					picks.choose(option.isCustom ? customOption(option.value) : option);
					sync();
				},
				multiSelect,
				() => takesCustomPick(field),
				req.newNoteName
					? this.noteNameExists(req.newNoteName, options.map((option) => option.path))
					: undefined,
			);
			control.suggesters.push(suggester);
		} catch {
			// A failed suggester should not break the rest of the one-page form.
			input.setDisabled(true);
		}

		if (req.dependsOn) {
			this.followAnswers(control, input, placeholder, picks, (offered) => {
				input.setValue("");
				options = offered ? filePickerOptions(offered) : [];
				if (offered) {
					field = offered;
					input.inputEl.setAttribute("aria-label", nameOf(field));
				}
				sync();
				suggester?.refresh();
			});
		}
		sync();
	}
}

/** Without a field to wait for, an answer leaves nothing to pick from, such as one with braces in it. */
const waitingHint = (label: string | undefined) => label ? `Fill in “${label}” first` : "No options";

/** Every FIELD takes a value of the user's own. A FILE does when it says so. */
const takesCustomPick = ({ type, suggesterConfig }: FieldRequirement) => type !== "file-picker" || (suggesterConfig?.allowCustomInput ?? false);

/** The `{{FIELD:...}}` specifier. A field that shares no name has it in its id. */
function specifierOf({ id, fieldSpecifier }: FieldRequirement): string {
	return fieldSpecifier ?? (id.startsWith(FIELD_VARIABLE_PREFIX) ? id.slice(FIELD_VARIABLE_PREFIX.length) : id);
}

interface PickChip {
	label: string;
	title?: string;
	remove: () => void;
}

/** Shows a picker's picks, each with a button that removes it. */
function renderChips(selectionEl: HTMLElement, picks: PickChip[], afterRemove: () => void): void {
	const cls = "qa-onepage-file-picker";
	selectionEl.empty();
	for (const pick of picks) {
		const chip = selectionEl.createDiv({ cls: `${cls}__chip` });
		if (pick.title) chip.setAttribute("title", pick.title);
		chip.createSpan({ cls: `${cls}__chip-label`, text: pick.label });
		const remove = chip.createEl("button", { cls: `${cls}__remove`, text: "×" });
		remove.type = "button";
		remove.setAttribute("aria-label", `Remove ${pick.label}`);
		remove.addEventListener("click", () => {
			pick.remove();
			afterRemove();
		});
	}
}

function filePickerOptions({ options = [], displayOptions = options, optionAliases }: FieldRequirement): FilePickerOption[] {
	return options.map((value, index) => {
		const decoded = decodeFileValue(value);
		return {
			value,
			label: displayOptions[index] ?? value,
			path: decoded.kind === "file" ? decoded.path : value,
			aliases: optionAliases?.[index],
		};
	});
}

/** A typed pick is the same one as any pick it reads the same as. */
function isSamePick(pick: SuggesterOption, option: SuggesterOption, caseSensitive: boolean): boolean {
	return option.isCustom ? labelsMatch(pick.label, option.label, caseSensitive) : pick.key === option.key;
}

function suggesterOptions(req: FieldRequirement): SuggesterOption[] {
	const labels = req.displayOptions ?? [];
	return (req.options ?? []).map((value, index) => ({
		key: `opt:${index}`,
		value,
		label: normalizeDisplayItem(labels[index] ?? value),
	}));
}

function resolveSeededMultiPicks(
	seed: string | readonly string[] | undefined,
	options: readonly SuggesterOption[],
	config: { allowCustomInput: boolean; caseSensitive: boolean; separator: string },
): SuggesterOption[] {
	if (seed === undefined) return [];
	const findOption = (text: string) =>
		options.find((option) => option.value === text) ??
		options.find((option) => labelsMatch(option.label, text, config.caseSensitive));

	if (typeof seed !== "string") {
		const picks: SuggesterOption[] = [];
		for (const value of seed) {
			const option = findOption(value);
			if (option) picks.push(option);
			else if (config.allowCustomInput && value.trim()) picks.push(customSuggesterOption(value.trim()));
		}
		return picks;
	}

	const rawExact = options.find((option) => option.value === seed);
	if (rawExact) return [rawExact];

	const trimmed = seed.trim();
	if (!trimmed) return [];
	const whole = findOption(trimmed);
	if (whole) return [whole];

	if (config.separator) {
		const candidates = joinCandidates(options);
		const matched = matchJoinedOptions(trimmed, candidates, config);
		if (matched) return matched;
		if (!config.allowCustomInput) {
			return extractKnownJoinedOptions(trimmed, candidates, config);
		}
	}

	return config.allowCustomInput ? [customSuggesterOption(trimmed)] : [];
}

type JoinCandidate = { text: string; option: SuggesterOption };

function joinCandidates(options: readonly SuggesterOption[]): JoinCandidate[] {
	return options
		.flatMap((option) =>
			option.value === option.label
				? [{ text: option.label, option }]
				: [{ text: option.value, option }, { text: option.label, option }],
		)
		.filter(({ text }) => text.length > 0)
		.sort((a, b) => b.text.length - a.text.length);
}

function advancePastSeparator(text: string, end: number, separator: string): number {
	if (end === text.length) return end;
	if (separator === ", ") {
		if (text[end] !== ",") return -1;
		let next = end + 1;
		while (next < text.length && /\s/.test(text[next])) next++;
		return next;
	}
	if (!text.startsWith(separator, end)) return -1;
	let next = end + separator.length;
	while (next < text.length && /\s/.test(text[next])) next++;
	return next;
}

function skipUnmatchedSegment(text: string, pos: number, separator: string): number {
	const delimiter = separator === ", " ? "," : separator;
	const index = text.indexOf(delimiter, pos);
	if (index < 0) return text.length;
	let next = index + delimiter.length;
	while (next < text.length && /\s/.test(text[next])) next++;
	return next;
}

function matchJoinedOptions(
	text: string,
	candidates: readonly JoinCandidate[],
	config: { caseSensitive: boolean; separator: string },
): SuggesterOption[] | null {
	const failed = new Set<number>();
	const solve = (pos: number): SuggesterOption[] | null => {
		if (pos === text.length) return [];
		if (failed.has(pos)) return null;
		for (const candidate of candidates) {
			const end = pos + candidate.text.length;
			if (end > text.length) continue;
			if (!labelsMatch(text.slice(pos, end), candidate.text, config.caseSensitive)) continue;
			const next = advancePastSeparator(text, end, config.separator);
			if (next < 0) continue;
			const tail = solve(next);
			if (tail) return [candidate.option, ...tail];
		}
		failed.add(pos);
		return null;
	};
	const matched = solve(0);
	return matched && matched.length > 0 ? matched : null;
}

function extractKnownJoinedOptions(
	text: string,
	candidates: readonly JoinCandidate[],
	config: { caseSensitive: boolean; separator: string },
): SuggesterOption[] {
	const memo = new Map<number, { score: number; picks: SuggesterOption[] }>();
	const best = (pos: number): { score: number; picks: SuggesterOption[] } => {
		if (pos === text.length) return { score: 0, picks: [] };
		const cached = memo.get(pos);
		if (cached) return cached;

		let winner = best(skipUnmatchedSegment(text, pos, config.separator));
		for (const candidate of candidates) {
			const end = pos + candidate.text.length;
			if (end > text.length) continue;
			if (!labelsMatch(text.slice(pos, end), candidate.text, config.caseSensitive)) continue;
			const next = advancePastSeparator(text, end, config.separator);
			if (next < 0) continue;
			const tail = best(next);
			const score = candidate.text.length + tail.score;
			if (score > winner.score) {
				winner = { score, picks: [candidate.option, ...tail.picks] };
			}
		}
		memo.set(pos, winner);
		return winner;
	};
	return best(0).picks;
}
