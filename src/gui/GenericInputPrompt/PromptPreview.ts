import type { InputPromptPreview } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { createRenderFallbackWarner } from "../suggesters/utils";

/** The region between a prompt's field and its buttons that a script's `preview` fills. */
export class PromptPreview {
	private readonly el: HTMLElement;
	private latestUpdate = 0;
	private readonly warnFailure = createRenderFallbackWarner("The prompt's preview function failed");

	constructor(
		container: HTMLElement,
		private readonly inputEl: HTMLInputElement | HTMLTextAreaElement,
		private readonly render: InputPromptPreview,
		private readonly onRendered: () => void,
	) {
		this.el = container.createDiv({ cls: "qa-prompt-preview", attr: { role: "status" } });
		this.update();
	}

	update(): void {
		void this.renderLatest(++this.latestUpdate);
	}

	destroy(): void {
		this.latestUpdate++;
	}

	private async renderLatest(update: number): Promise<void> {
		// The prompt's constructor makes the first one, before a subclass is ready.
		await Promise.resolve();
		try {
			const content = await this.render(readInputPromptContext(this.inputEl));
			if (update !== this.latestUpdate) return;
			this.el.replaceChildren(...(content ? [content] : []));
		} catch (error) {
			// A script may cancel its older request, which is not a failure.
			if (update !== this.latestUpdate) return;
			this.warnFailure(error);
			// The last preview no longer describes the text.
			this.el.replaceChildren();
		}
		this.onRendered();
	}
}
