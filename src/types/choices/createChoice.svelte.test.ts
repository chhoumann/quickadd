// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createChoice } from "./createChoice";
import {
	createAIAssistantCommand,
	createChoiceCommand,
	createConditionalCommand,
	createEditorCommand,
	createNestedChoiceCommand,
	createObsidianCommand,
	createOpenFileCommand,
	createUserScript,
	createWaitCommand,
} from "../macros/createCommand";
import { CommandType, EditorCommandType } from "../macros/commands";
import type { ChoiceType } from "./choiceType";

const newChoices = (["Template", "Capture", "Macro", "Multi"] satisfies ChoiceType[]).map(
	(type) => [type, () => createChoice(type, "New")] as const,
);
const newCommands: [CommandType, () => object][] = [
	[CommandType.Obsidian, () => createObsidianCommand("Toggle", "app:toggle")],
	[CommandType.UserScript, () => createUserScript("script", "Scripts/script.js")],
	[CommandType.Choice, () => createChoiceCommand("Inbox", "inbox-id")],
	[CommandType.Wait, () => createWaitCommand(100)],
	[CommandType.NestedChoice, () => createNestedChoiceCommand(createChoice("Capture", "Nested"))],
	[CommandType.EditorCommand, () => createEditorCommand(EditorCommandType.Copy)],
	[CommandType.AIAssistant, () => createAIAssistantCommand({ model: "m", modelRef: { providerId: "p", name: "m" }, systemPrompt: "" })],
	[CommandType.OpenFile, () => createOpenFileCommand()],
	[CommandType.Conditional, () => createConditionalCommand()],
];

describe("new choices and macro steps", () => {
	it("covers every command type", () => {
		expect(newCommands.map(([type]) => type).sort()).toEqual(Object.values(CommandType).sort());
	});

	it.each([...newChoices, ...newCommands])("saves and loads a new %s unchanged", (_type, create) => {
		const created = create();
		expect(JSON.parse(JSON.stringify(created))).toStrictEqual(created);
	});

	// $state tracks edits inside plain objects only. A class instance would be
	// left alone, so a step edited in the session that added it would not update.
	it.each([...newChoices, ...newCommands])("is tracked by $state right after adding a %s", (_type, create) => {
		const created = create();
		const state = $state({ items: [created] });
		expect(state.items[0]).not.toBe(created);
	});

	it("gives each one its own id", () => {
		const ids = [...newChoices, ...newCommands].flatMap(([, create]) => [create(), create()] as { id: string }[]).map(({ id }) => id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	// These strings are stored in data.json and label the macro builder's dropdown.
	it("keeps the stored editor command names", () => {
		expect(Object.values(EditorCommandType)).toEqual([
			"Copy",
			"Cut",
			"Paste",
			"Paste with format",
			"Select active line",
			"Select link on active line",
			"Move cursor to file start",
			"Move cursor to file end",
			"Move cursor to line start",
			"Move cursor to line end",
		]);
	});
});
