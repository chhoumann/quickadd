import type ICaptureChoice from "src/types/choices/ICaptureChoice";
import type IChoice from "src/types/choices/IChoice";
import type ITemplateChoice from "src/types/choices/ITemplateChoice";
import { CommandType, type ICommand, type IUserScript } from "src/types/macros/commands";

export type DeferralReason =
	| "nestedMacroGroup"
	| "interactivePicker"
	| "unresolvableChoice"
	| "conditionalBranch"
	| "choiceOptedOut"
	| "afterOpaqueStep"
	| "runsUserCode";

type StepCollect =
	| { kind: "scanChoice"; choice: ITemplateChoice | ICaptureChoice }
	| { kind: "scriptInputs"; command: IUserScript }
	| { kind: "none" };

export interface StepRole {
	collect: StepCollect;
	opaque: DeferralReason | null;
	deferred: DeferralReason | null;
}

function noneRole(deferred: DeferralReason | null = null): StepRole {
	return { collect: { kind: "none" }, opaque: null, deferred };
}

function cutRole(reason: DeferralReason): StepRole {
	return { collect: { kind: "none" }, opaque: reason, deferred: reason };
}

/**
 * A type this version doesn't know: written by a newer QuickAdd, or retired.
 * The run skips such a step with a notice, so it asks for nothing. Typed
 * `never` so that a new type still has to be handled above.
 */
function unknownTypeRole(_step: never, deferred: DeferralReason | null = null): StepRole {
	return noneRole(deferred);
}

function roleForResolvedChoice(choice: IChoice | null): StepRole {
	if (!choice) return noneRole("unresolvableChoice");

	switch (choice.type) {
		case "Template":
		case "Capture":
			return { collect: { kind: "scanChoice", choice }, opaque: null, deferred: null };
		case "Macro":
			return cutRole("nestedMacroGroup");
		case "Multi":
			return cutRole("interactivePicker");
		default:
			return unknownTypeRole(choice, "unresolvableChoice");
	}
}

export function classifyStep(
	command: ICommand,
	resolveChoice: (id: string) => IChoice | null,
): StepRole {
	switch (command.type) {
		case CommandType.NestedChoice:
			return roleForResolvedChoice(command.choice ?? null);
		case CommandType.Choice:
			return roleForResolvedChoice(resolveChoice(command.choiceId));
		case CommandType.UserScript:
			return { collect: { kind: "scriptInputs", command }, opaque: "runsUserCode", deferred: null };
		case CommandType.AIAssistant:
			return { collect: { kind: "none" }, opaque: "runsUserCode", deferred: null };
		case CommandType.Conditional:
			return cutRole("conditionalBranch");
		case CommandType.Obsidian:
		case CommandType.EditorCommand:
		case CommandType.Wait:
		case CommandType.OpenFile:
			return noneRole();
		default:
			return unknownTypeRole(command);
	}
}
