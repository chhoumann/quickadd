import { type EditorChange, type EditorPosition, MarkdownView } from "obsidian";
import { vi } from "vitest";
import { CaptureChoiceEngine } from "src/engine/CaptureChoiceEngine";
import type { IChoiceExecutor } from "src/IChoiceExecutor";
import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import { createCaptureChoice } from "src/types/choices/createChoice";
import { createChoiceExecutor } from "./createChoiceExecutor";
import { testFormatterRuntime } from "./formatterRuntime";
import { createMemoryApp } from "./memoryApp";

interface CaptureRunOptions {
	notes?: Record<string, string>;
	/** Changes a Capture that writes "captured" to the bottom of Inbox.md. */
	choice?: (choice: ICaptureChoice) => void;
	settings?: Record<string, unknown>;
	/** Answers collected before the run, by variable name. */
	variables?: Record<string, unknown>;
	executor?: Partial<IChoiceExecutor>;
}

/** A Capture and the vault it runs against, with the real formatter and engine. */
export function captureRun({ notes = { "Inbox.md": "" }, choice: configure, settings, variables = {}, executor: overrides }: CaptureRunOptions = {}) {
	const memory = createMemoryApp(notes);
	const plugin = {
		settings: { globalVariables: {}, choices: [], showCaptureNotification: true, useSelectionAsCaptureValue: false, ...settings },
	} as never;
	const choice = createCaptureChoice("Log");
	choice.captureTo = "Inbox.md";
	choice.prepend = true;
	choice.format = { enabled: true, format: "captured" };
	configure?.(choice);
	const outcome = vi.fn();
	const aborted = vi.fn();
	const executor = Object.assign(createChoiceExecutor(), {
		interactive: true, variables: new Map(Object.entries(variables)), recordExecutionResult: outcome, signalAbort: aborted,
	}, overrides);
	return {
		...memory,
		choice,
		executor,
		/** What the run reported it did, or why it failed. */
		outcome,
		aborted,
		run: () => new CaptureChoiceEngine(memory.app, plugin, testFormatterRuntime(memory.app, plugin), choice, executor).run(),
	};
}

/** Shows Inbox.md in the active editor, with the cursor at the end of the note's text. */
export function showInEditor({ spies, file, read, write }: ReturnType<typeof createMemoryApp>, save: () => Promise<void> = async () => {}): void {
	const text = () => read("Inbox.md") ?? "";
	const posToOffset = ({ line, ch }: EditorPosition) =>
		text().split("\n").slice(0, line).reduce((offset, before) => offset + before.length + 1, ch);
	const offsetToPos = (offset: number): EditorPosition => {
		const lines = text().slice(0, offset).split("\n");
		return { line: lines.length - 1, ch: lines[lines.length - 1].length };
	};
	const cursor = () => offsetToPos(text().length);
	const transaction = ({ changes }: { changes: EditorChange[] }) => write("Inbox.md", changes
		.map(({ from, to = from, text: inserted }) => ({ from: posToOffset(from), to: posToOffset(to), inserted }))
		.sort((a, b) => b.from - a.from)
		.reduce((result, { from, to, inserted }) => result.slice(0, from) + inserted + result.slice(to), text()));
	const editor = {
		getSelection: () => "", getValue: text, getLine: (line: number) => text().split("\n")[line],
		getCursor: cursor, listSelections: () => [{ anchor: cursor(), head: cursor() }],
		posToOffset, offsetToPos, transaction,
		replaceRange: (inserted: string, from: EditorPosition) => transaction({ changes: [{ from, text: inserted }] }),
		replaceSelection: (inserted: string) => transaction({ changes: [{ from: cursor(), text: inserted }] }),
		setCursor: () => {}, setSelections: () => {},
	};
	const note = file("Inbox.md");
	spies.workspace.getActiveFile.mockReturnValue(note);
	spies.workspace.getActiveViewOfType.mockReturnValue(Object.assign(
		Object.create(MarkdownView.prototype) as MarkdownView, { file: note, save, getMode: () => "source", editor },
	));
}

/** Puts an image, and no text, on the clipboard. */
export function copyImageToClipboard(): void {
	vi.stubGlobal("navigator", {
		clipboard: {
			readText: async () => "",
			read: async () => [{ types: ["image/png"], getType: async () => new Blob(["image"], { type: "image/png" }) }],
			writeText: vi.fn(async () => {}),
		},
	});
}
