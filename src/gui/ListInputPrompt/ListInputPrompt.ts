import type { App, TextComponent } from "obsidian";
import type { InputPromptOptions } from "../../types/inputPrompt";
import { TEXT_LIST_PLACEHOLDER, TextListInput } from "../ChipInput/TextListInput";
import { TextPromptModal } from "../GenericInputPrompt/TextPromptModal";

function encodeEntries(entries: string[]): string {
	return entries.length > 0 ? JSON.stringify(entries) : "";
}

function decodeEntries(text: string | undefined): string[] {
	return text ? (JSON.parse(text) as string[]) : [];
}

/**
 * Asks for the entries of a `{{VALUE:<name>|multi}}`. Enter adds the typed text
 * as a chip, and submits once the box is empty. The answer and the kept draft
 * are the entries as JSON, so an entry can hold any text.
 */
export default class ListInputPrompt extends TextPromptModal<TextComponent> {
	private list: TextListInput;

	public static async Prompt(
		app: App,
		header: string,
		entries: string[],
		options?: InputPromptOptions,
	): Promise<string[]> {
		const prompt = new ListInputPrompt(app, header, TEXT_LIST_PLACEHOLDER, encodeEntries(entries), undefined, options);
		return decodeEntries(await prompt.waitForClose);
	}

	protected getPromptKind(): "list" {
		return "list";
	}

	// Obsidian focuses the first focusable element after onOpen, which is a chip's
	// remove button when the prompt starts with entries.
	override open(): void {
		super.open();
		this.list.input.inputEl.focus();
	}

	protected createInputField(container: HTMLElement, placeholder?: string, value?: string): TextComponent {
		this.list = new TextListInput(container, {
			entries: decodeEntries(value),
			onChange: () => this.onInputChanged(),
		});
		return this.configureInput(this.list.input, placeholder);
	}

	protected override readInput(): string {
		return encodeEntries(this.list.entries);
	}

	protected override onInputChanged(): void {
		super.onInputChanged(this.readInput());
	}

	/** An Enter that added a chip is spent, also while it is held. */
	protected shouldSubmit(evt: KeyboardEvent): boolean {
		return !evt.isComposing && !evt.defaultPrevented && !evt.repeat && evt.key === "Enter";
	}
}
