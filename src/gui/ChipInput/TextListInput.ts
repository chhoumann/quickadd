import { ChipInput } from "./ChipInput";

export const TEXT_LIST_PLACEHOLDER = "Type a value and press Enter";

interface TextListInputOptions {
	entries: readonly string[];
	placeholder?: string;
	onChange: (entries: readonly string[]) => void;
	/** Whether two entries are the same one, which the list then holds once. */
	isSame?: (a: string, b: string) => boolean;
}

/** A {@link ChipInput} for typed text: Enter turns the text in the box into a chip. */
export class TextListInput extends ChipInput<string> {
	private readonly isSame: (a: string, b: string) => boolean;

	constructor(containerEl: HTMLElement, { entries, placeholder, onChange, isSame = (a, b) => a === b }: TextListInputOptions) {
		super(containerEl, {
			chips: entries.filter((entry, index) => entries.findIndex((other) => isSame(other, entry)) === index),
			placeholder: placeholder ?? TEXT_LIST_PLACEHOLDER,
			label: (entry) => entry,
			onChange,
		});
		this.isSame = isSame;
		this.input.inputEl.addEventListener("keydown", (event) => {
			if (event.isComposing || event.key !== "Enter" || event.ctrlKey || event.metaKey) return;
			if (!this.input.inputEl.value.trim()) return;
			event.preventDefault();
			this.addText();
		});
	}

	/** The chips, and the text in the box as the entry it would become. */
	get entries(): string[] {
		const text = this.input.inputEl.value.trim();
		return text && !this.chips.some((chip) => this.isSame(chip, text)) ? [...this.chips, text] : [...this.chips];
	}

	/** Turns the text in the box into a chip. Text that is already one is only cleared. */
	addText(): void {
		const added = this.entries.length > this.chips.length;
		const text = this.input.inputEl.value.trim();
		this.input.setValue("");
		if (added) this.add(text);
	}
}
