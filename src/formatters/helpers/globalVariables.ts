import { GLOBAL_VAR_REGEX } from "../../constants";
import { unescapePipesInTokens } from "../../utils/pipeEscapes";
import { everyToken } from "./tokenScan";

/** Globals may nest, but expansion stops after five passes, including cycles. */
export function expandGlobalVariables(
	input: string,
	variables: Readonly<Record<string, string>> | undefined,
): string {
	let output = input;
	for (let pass = 0; pass < 5 && GLOBAL_VAR_REGEX.test(output); pass++) {
		output = output.replace(everyToken(GLOBAL_VAR_REGEX), (match, rawName) => {
			const name = String(rawName ?? "").trim();
			if (!name) return match;
			const snippet = variables?.[name];
			return typeof snippet === "string"
				? unescapePipesInTokens(snippet)
				: "";
		});
	}
	return output;
}
