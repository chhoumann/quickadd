import { getQuickAddInstance } from "src/quickAddInstance";
import { CommandType, type ICommand } from "src/types/macros/commands";
import { getConditionSummary } from "./conditionalHelpers";

export function getCommandDisplayName(cmd: ICommand): string {
	if (cmd.type === CommandType.Choice) {
		try {
			return getQuickAddInstance().getChoiceById(cmd.choiceId).name;
		} catch {
			return "(missing choice)";
		}
	}

	if (cmd.type === CommandType.Conditional) {
		return `If ${getConditionSummary(cmd.condition)}`;
	}

	return cmd.name;
}
