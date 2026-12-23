import type { ModelRef } from "../../ai/Provider";
import type { OpenAIModelParameters } from "../../ai/OpenAIModelParameters";
import type IChoice from "../choices/IChoice";
import type { OpenLocation } from "../fileOpening";
import type { NewTabDirection } from "../newTabDirection";

export enum CommandType {
	Obsidian = "Obsidian",
	UserScript = "UserScript",
	Choice = "Choice",
	Wait = "Wait",
	NestedChoice = "NestedChoice",
	EditorCommand = "EditorCommand",
	AIAssistant = "AIAssistant",
	OpenFile = "OpenFile",
	Conditional = "Conditional",
}

/** What every macro step has, whatever its type. */
export interface CommandBase<Type extends CommandType> {
	name: string;
	type: Type;
	id: string;
}

export interface IObsidianCommand extends CommandBase<CommandType.Obsidian> {
	commandId: string;
}

export interface IUserScript extends CommandBase<CommandType.UserScript> {
	path: string;
	settings: { [key: string]: unknown };
}

export interface IChoiceCommand extends CommandBase<CommandType.Choice> {
	choiceId: string;
}

export interface INestedChoiceCommand extends CommandBase<CommandType.NestedChoice> {
	choice: IChoice;
}

export interface IWaitCommand extends CommandBase<CommandType.Wait> {
	time: number;
}

// Member order is the macro builder's dropdown order.
export enum EditorCommandType {
	Copy = "Copy",
	Cut = "Cut",
	Paste = "Paste",
	PasteWithFormat = "Paste with format",
	SelectActiveLine = "Select active line",
	SelectLinkOnActiveLine = "Select link on active line",
	MoveCursorToFileStart = "Move cursor to file start",
	MoveCursorToFileEnd = "Move cursor to file end",
	MoveCursorToLineStart = "Move cursor to line start",
	MoveCursorToLineEnd = "Move cursor to line end",
}

export interface IEditorCommand extends CommandBase<CommandType.EditorCommand> {
	editorCommandType: EditorCommandType;
}

export interface IOpenFileCommand extends CommandBase<CommandType.OpenFile> {
	/** File path with optional formatting like "{{DATE}}todo.md" */
	filePath: string;

	/** Open file options */
	openInNewTab?: boolean;
	direction?: NewTabDirection;
	location?: OpenLocation;
	focus?: boolean;
}

export interface IAIAssistantCommand extends CommandBase<CommandType.AIAssistant> {
	/** Model name, or the "Ask me" sentinel. Kept in sync with modelRef (legacy readers, downgrades). */
	model: string;
	/**
	 * Provider-scoped identity of the pinned model. Preferred over `model` at
	 * runtime; absent for "Ask me" and for commands from pre-2.19 data that the
	 * migration could not resolve. Writers keep `model === modelRef.name`.
	 */
	modelRef?: ModelRef;
	systemPrompt: string;
	outputVariableName: string;
	modelParameters: Partial<OpenAIModelParameters>;
	promptTemplate: {
		enable: boolean;
		name: string;
	};
}

export type ConditionalOperator =
	| "equals"
	| "notEquals"
	| "lessThan"
	| "lessThanOrEqual"
	| "greaterThan"
	| "greaterThanOrEqual"
	| "contains"
	| "notContains"
	| "isTruthy"
	| "isFalsy";

export type ConditionalValueType = "string" | "number" | "boolean";

export interface VariableCondition {
	mode: "variable";
	variableName: string;
	operator: ConditionalOperator;
	valueType: ConditionalValueType;
	expectedValue?: string;
}

export interface ScriptCondition {
	mode: "script";
	scriptPath: string;
	exportName?: string;
}

export type ConditionalCondition = VariableCondition | ScriptCondition;

export interface IConditionalCommand extends CommandBase<CommandType.Conditional> {
	condition: ConditionalCondition;
	thenCommands: ICommand[];
	elseCommands: ICommand[];
}

/** Any macro step. Checking `type` narrows it to that type's settings. */
export type ICommand =
	| IObsidianCommand
	| IUserScript
	| IChoiceCommand
	| INestedChoiceCommand
	| IWaitCommand
	| IEditorCommand
	| IOpenFileCommand
	| IAIAssistantCommand
	| IConditionalCommand;

export interface IMacro {
	name: string;
	id: string;
	commands: ICommand[];
}
