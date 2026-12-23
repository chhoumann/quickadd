import type { ModelRef } from "../../ai/Provider";
import type IChoice from "../choices/IChoice";
import { uuidv4 } from "../../utils/uuid";
import {
	type CommandBase,
	CommandType,
	type EditorCommandType,
	type IAIAssistantCommand,
	type IChoiceCommand,
	type IConditionalCommand,
	type IEditorCommand,
	type IMacro,
	type INestedChoiceCommand,
	type IObsidianCommand,
	type IOpenFileCommand,
	type IUserScript,
	type IWaitCommand,
} from "./commands";

// New steps are plain data, like a new choice (see choices/createChoice.ts).

function commandBase<Type extends CommandType>(type: Type, name: string): CommandBase<Type> {
	return { name, type, id: uuidv4() };
}

export function createMacro(name: string): IMacro {
	return { name, id: uuidv4(), commands: [] };
}

export function createObsidianCommand(name: string, commandId: string): IObsidianCommand {
	return { ...commandBase(CommandType.Obsidian, name), commandId };
}

export function createUserScript(name: string, path: string): IUserScript {
	return { ...commandBase(CommandType.UserScript, name), path, settings: {} };
}

/** Runs a choice from the choice list. */
export function createChoiceCommand(name: string, choiceId: string): IChoiceCommand {
	return { ...commandBase(CommandType.Choice, name), choiceId };
}

/** Runs a choice that only exists inside the macro. */
export function createNestedChoiceCommand(choice: IChoice): INestedChoiceCommand {
	return { ...commandBase(CommandType.NestedChoice, choice.name), choice };
}

export function createWaitCommand(time: number): IWaitCommand {
	return { ...commandBase(CommandType.Wait, "Wait"), time };
}

export function createEditorCommand(editorCommandType: EditorCommandType): IEditorCommand {
	return { ...commandBase(CommandType.EditorCommand, editorCommandType), editorCommandType };
}

export function createOpenFileCommand(filePath = "{{DATE}}.md"): IOpenFileCommand {
	return {
		...commandBase(CommandType.OpenFile, `Open file: ${filePath}`),
		filePath,
		openInNewTab: false,
		focus: true,
	};
}

export function createConditionalCommand(
	overrides: Partial<Pick<IConditionalCommand, "name" | "condition" | "thenCommands" | "elseCommands">> = {},
): IConditionalCommand {
	return {
		...commandBase(CommandType.Conditional, "If condition"),
		condition: { mode: "variable", variableName: "", operator: "isTruthy", valueType: "string" },
		thenCommands: [],
		elseCommands: [],
		...overrides,
	};
}

export function createAIAssistantCommand(defaults: {
	model: string;
	modelRef: ModelRef | undefined;
	systemPrompt: string;
}): IAIAssistantCommand {
	return {
		...commandBase(CommandType.AIAssistant, "AI Assistant"),
		model: defaults.model,
		modelRef: defaults.modelRef && { ...defaults.modelRef },
		systemPrompt: defaults.systemPrompt,
		outputVariableName: "output",
		promptTemplate: { enable: false, name: "" },
		// Empty on purpose: only sampling parameters the user explicitly sets are
		// sent, since current frontier models reject some defaults with a 400.
		modelParameters: {},
	};
}
