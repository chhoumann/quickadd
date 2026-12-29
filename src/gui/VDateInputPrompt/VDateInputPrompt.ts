import type { App, Debouncer } from "obsidian";
import { Notice, TextComponent, debounce } from "obsidian";
import GenericInputPrompt from "../GenericInputPrompt/GenericInputPrompt";
import type { InputPromptOptions } from "../../types/inputPrompt";
import {
	attachCalendarToggle,
	createDatePicker,
	type DatePickerController,
} from "../date-picker/datePicker";
import { formatISODate, parseNaturalLanguageDate } from "../../utils/dateParser";
import { positionInputPromptCursor } from "../inputPromptCursor";
import { settingsStore } from "../../settingsStore";
import {
	formatDateAliasInline,
	getOrderedDateAliases,
} from "../../utils/dateAliases";
import {
	decodeDateToken,
	defaultDateVariableFormat,
	encodeDateToken,
	isDateToken,
} from "../../utils/dateTokenCodec";

/** What the field's text stands for: the preview, the calendar and the answer all follow it. */
interface DateReading {
	iso?: string;
	/** The formatted date, or why there is none. */
	text: string;
	isError?: boolean;
}

export default class VDateInputPrompt extends GenericInputPrompt {
	protected supportsPeek(): boolean {
		return false;
	}
	private dateFormat: string;
	private refreshPreviewDebounced?: Debouncer<[], void>;
	private defaultValue: string | undefined;
	private withTime: boolean;
	private dateFieldEl: HTMLElement;
	private pickerHostEl: HTMLElement;
	private previewBoxEl: HTMLElement;
	private datePicker?: DatePickerController;
	private unsubscribeCalendarToggle?: () => void;
	/** The date last chosen in the calendar, which can be more exact than its text. */
	private picked?: { iso: string; text: string };

	public static Prompt(
		app: App,
		header: string,
		placeholder?: string,
		defaultValue?: string,
		dateFormat?: string,
		options?: InputPromptOptions,
		withTime?: boolean
	): Promise<string> {
		const newPromptModal = new VDateInputPrompt(
			app,
			header,
			placeholder,
			defaultValue,
			dateFormat,
			options,
			withTime
		);
		return newPromptModal.waitForClose;
	}

	protected constructor(
		app: App,
		header: string,
		placeholder?: string,
		defaultValue?: string,
		dateFormat?: string,
		options?: InputPromptOptions,
		withTime?: boolean
	) {
		super(app, header, placeholder, defaultValue ?? "", undefined, {
			...options,
			preview: ({ value }) => this.showDate(value),
		});

		this.containerEl.addClass("qaDatePrompt");
		this.withTime = withTime === true;
		// A |time/|datetime token without an explicit format gets a datetime
		// default so the rendered value carries the time the user picked.
		this.dateFormat = dateFormat || defaultDateVariableFormat(this.withTime);
		this.defaultValue = defaultValue;

		// Mount the picker here (NOT in createInputField, which runs during the
		// super() display() call before this.withTime is set), so the time
		// control reflects the |time/|datetime flag.
		this.datePicker = createDatePicker({
			container: this.pickerHostEl,
			withTime: this.withTime,
			onSelect: (iso) => {
				if (iso) this.showPicked(iso);
				else this.setField("");
				this.onInputChanged(this.input);
				// A choice needs no wait, and a later redraw could swallow the next click.
				this.refreshPreviewDebounced?.cancel();
				super.refreshPreview();
			},
		});
		this.unsubscribeCalendarToggle = attachCalendarToggle(this.dateFieldEl, this.pickerHostEl);
		this.addAliases();

		// A run that failed keeps what this prompt submitted, `@date:<ISO>`. Show
		// that date the way the picker would, without counting it as an edit. The
		// prompt already opened, so place the cursor again for the new text. A kept
		// value that isn't a date stays as it is, so the field shows what submits.
		const keptIso = decodeDateToken(this.input)?.trim();
		if (keptIso && formatISODate(keptIso, this.dateFormat) !== null) {
			this.showPicked(keptIso);
			positionInputPromptCursor(this.inputComponent.inputEl, options);
		}

		this.refreshPreviewDebounced = debounce(() => super.refreshPreview(), 250, true);
	}

	protected createInputField(
		container: HTMLElement,
		placeholder?: string,
		value?: string
	) {
		container.addClass("qa-date-input");

		// Create TextComponent directly to avoid duplicate onChange listeners
		this.dateFieldEl = container.createDiv({ cls: "qa-date-field" });
		const textComponent = new TextComponent(this.dateFieldEl);

		textComponent.inputEl.addClass("qa-vdate-input");
		textComponent
			.setPlaceholder(placeholder ?? "")
			.setValue(value ?? "")
			.onChange((newValue) => this.onInputChanged(newValue))
			.inputEl.addEventListener("keydown", this.submitEnterCallback);

		// The picker is mounted from the constructor body, which knows withTime.
		this.pickerHostEl = container.createDiv({ cls: "qa-date-picker-container" });
		this.previewBoxEl = container.createDiv("vdate-preview-container");
		this.previewBoxEl.createDiv({ text: "Preview:", cls: "vdate-preview-label" });
		return textComponent;
	}

	protected previewHost(): HTMLElement {
		return this.previewBoxEl;
	}

	/** While the user types, wait: a half-typed date is not an error yet. */
	protected refreshPreview(): void {
		this.refreshPreviewDebounced?.();
	}

	private addAliases() {
		const { dateAliases } = settingsStore.getState();
		const count = getOrderedDateAliases(dateAliases).length;
		if (count === 0) return;
		const details = this.previewBoxEl.createEl("details", { cls: "vdate-alias-details" });
		details.createEl("summary", { cls: "vdate-alias-summary", text: `Aliases (${count})` });
		details.createDiv({ cls: "vdate-alias-list", text: formatDateAliasInline(dateAliases) });
	}

	private readField(value: string): DateReading {
		const input = value.trim();
		if (!input) {
			// Optional prompts take a cleared box at face value.
			if (this.isOptionalPrompt) return { text: "Will be left empty" };
			if (this.defaultValue) return this.parse(this.defaultValue);
			return { text: "Preview will appear here" };
		}
		const iso = decodeDateToken(input)?.trim() ||
			(input === this.picked?.text ? this.picked.iso : undefined);
		return iso ? { iso, text: this.formatIsoForInput(iso) } : this.parse(input);
	}

	private parse(text: string): DateReading {
		const { isValid, isoString, formatted, error } = parseNaturalLanguageDate(text, this.dateFormat);
		return isValid && isoString
			? { iso: isoString, text: formatted ?? this.formatIsoForInput(isoString) }
			: { text: error || "Unable to parse date", isError: true };
	}

	private showDate(value: string): HTMLElement {
		const { iso, text, isError } = this.readField(value);
		// The calendar already shows a date picked in it; the user may have moved on
		// to another month.
		this.datePicker?.setSelectedIso(iso, { updateView: iso !== this.picked?.iso });
		return createDiv({ cls: `vdate-preview-text${isError ? " is-error" : ""}`, text });
	}

	private formatIsoForInput(iso: string): string {
		const formatted = formatISODate(iso, this.dateFormat);
		if (formatted) return formatted;
		return iso.length >= 10 ? iso.slice(0, 10) : iso;
	}

	private showPicked(iso: string) {
		this.setField(this.formatIsoForInput(iso));
		this.picked = { iso, text: this.input };
		this.datePicker?.setSelectedIso(iso);
	}

	private setField(text: string) {
		this.inputComponent.inputEl.value = text;
		this.input = text;
		this.picked = undefined;
	}

	protected transformInputOnSubmit(input: string): string {
		const trimmed = input.trim();
		if (isDateToken(trimmed)) return trimmed;
		const { iso } = this.readField(input);
		if (iso) return encodeDateToken(iso);
		if (trimmed) {
			// The preview already shows this typed text is not a valid date; the
			// raw value is handed back verbatim (so nothing is silently dropped),
			// but surface a notice so the user/caller is not left without any
			// signal that the date could not be parsed.
			new Notice(
				`QuickAdd: "${trimmed}" could not be parsed as a date; using it as-is.`,
			);
		}
		return input;
	}

	onClose() {
		this.refreshPreviewDebounced?.cancel();
		this.unsubscribeCalendarToggle?.();

		// If input is empty and we have a default, use the default.
		// Never for optional prompts (incl. Skip): empty is the answer.
		if (!this.input.trim() && this.defaultValue && !this.isOptionalPrompt) {
			this.input = this.defaultValue;
		}

		super.onClose();
	}
}
