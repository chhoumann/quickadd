// @vitest-environment jsdom
import type { App } from "obsidian";
import { expect, it, vi } from "vitest";
import type { LinkOption } from "src/utils/fieldLinks";
import { LinkPickerInputSuggest } from "./LinkPickerInputSuggest";

const option = (label: string): LinkOption => ({ key: label, label, aliases: [], target: `[[${label}]]`, existing: true });

it("does not list notes that were read for an earlier answer", async () => {
	const app = { dom: { appContainerEl: document.body }, keymap: { pushScope() {}, popScope() {} } } as unknown as App;
	let arrive: (options: LinkOption[]) => void = () => {};
	const load = vi.fn()
		.mockReturnValueOnce(new Promise<LinkOption[]>((resolve) => { arrive = resolve; }))
		.mockResolvedValueOnce([option("Dune")]);
	const suggest = new LinkPickerInputSuggest(app, document.createElement("input"), load, vi.fn());

	const rows = suggest.getSuggestions("");
	suggest.reload();
	arrive([option("Emma")]);

	expect((await rows).map(({ item }) => item)).toEqual(["Dune"]);
});
