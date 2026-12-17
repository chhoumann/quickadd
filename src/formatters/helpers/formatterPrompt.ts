import { ChoiceAbortError } from "../../errors/ChoiceAbortError";
import type { IChoiceExecutor } from "../../IChoiceExecutor";
import type { PromptRoutingContext } from "../../interactive/routePrompt";

const DEFAULT_ROUTING_CONTEXT: PromptRoutingContext = { interactive: true };

/**
 * Normalizes an optional formatter executor to a `PromptRoutingContext` so
 * formatters constructed without a `ChoiceExecutor` still route to the app UI.
 */
export function formatterRoutingContext(
	executor: IChoiceExecutor | undefined,
): PromptRoutingContext {
	return executor ?? DEFAULT_ROUTING_CONTEXT;
}

/**
 * Headless branch for formatter token prompts (`{{VALUE}}`, `{{MVALUE}}`,
 * `{{FIELD:...}}`, `{{FILE:...}}`, `{{VDATE:...}}`).
 */
export function formatterPromptHeadless(what: string): () => Promise<never> {
	return async () => {
		throw new ChoiceAbortError(
			`This run is non-interactive but a value for ${what} was not provided up front. ` +
				`Pass it (e.g. a value- flag) or re-run with the ui flag.`,
		);
	};
}
