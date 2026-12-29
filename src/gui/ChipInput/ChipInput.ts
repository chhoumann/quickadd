import { TextComponent } from "obsidian";

interface ChipInputOptions<T> {
	chips: readonly T[];
	placeholder: string;
	label: (chip: T) => string;
	/** Runs after a chip is added or removed. */
	onChange: (chips: readonly T[]) => void;
	/** Runs after the user removes a chip. */
	onRemove?: () => void;
}

/** A text box below its entries, which are removable chips. What adds a chip is up to its owner. */
export class ChipInput<T> {
	readonly input: TextComponent;
	readonly chips: T[];
	private readonly chipsEl: HTMLElement;

	constructor(containerEl: HTMLElement, private readonly options: ChipInputOptions<T>) {
		const rootEl = containerEl.createDiv({ cls: "qa-chip-input" });
		this.chipsEl = rootEl.createDiv({ cls: "qa-chip-input__chips" });
		this.chipsEl.setAttribute("aria-live", "polite");
		this.input = new TextComponent(rootEl).setPlaceholder(options.placeholder);
		this.input.inputEl.addClass("qa-chip-input__input");
		this.input.inputEl.addEventListener("keydown", (event) => {
			if (event.isComposing || event.key !== "Backspace") return;
			if (this.input.inputEl.value !== "" || this.chips.length === 0) return;
			event.preventDefault();
			this.remove(this.chips.length - 1);
		});
		this.chips = [...options.chips];
		this.render();
	}

	add(chip: T): void {
		this.chips.push(chip);
		this.changed();
	}

	private remove(index: number): void {
		this.chips.splice(index, 1);
		this.changed();
		this.options.onRemove?.();
	}

	private changed(): void {
		this.render();
		this.options.onChange(this.chips);
	}

	private render(): void {
		this.chipsEl.empty();
		this.chipsEl.hidden = this.chips.length === 0;
		this.chips.forEach((chip, index) => {
			const label = this.options.label(chip);
			const chipEl = this.chipsEl.createDiv({ cls: "qa-chip-input__chip" });
			chipEl.createSpan({ cls: "qa-chip-input__chip-label", text: label });
			const removeEl = chipEl.createEl("button", { cls: "qa-chip-input__remove", text: "×" });
			removeEl.type = "button";
			removeEl.setAttribute("aria-label", `Remove ${label}`);
			removeEl.addEventListener("click", () => {
				this.input.inputEl.focus();
				this.remove(index);
			});
		});
	}
}
