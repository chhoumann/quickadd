import type { ChoiceBase } from "./IChoice";
import type { IMacro } from "../macros/commands";

export default interface IMacroChoice extends ChoiceBase<"Macro"> {
	macro: IMacro;
	runOnStartup: boolean;
}
