import { QA_INTERNAL_DATE_ORIGIN } from "src/constants";
import type IChoice from "src/types/choices/IChoice";
import type { CallerDay, RunClocks } from "src/types/dateOrigin";
import { dateOriginInput, planDateOrigin } from "src/utils/resolveDateOrigin";

/**
 * The clocks the run will format `{{DATE}}` with, from the choice's Which day
 * and the answers so far (mirrors `ChoiceExecutor.resolveDateOrigin`). "unknown"
 * while an answer that is still missing decides the day.
 */
export function plannedClocks(
	choice: IChoice,
	executor: { clocks?: RunClocks; callerDay?: CallerDay },
	answers: Map<string, unknown>,
): RunClocks | "unknown" | undefined {
	const { setting, clocks } = dateOriginInput(choice, executor);
	const plan = planDateOrigin({
		setting,
		clocks,
		variables: answers,
		reservedSeed: setting?.kind === "ask" ? answers.get(QA_INTERNAL_DATE_ORIGIN) : undefined,
	});
	switch (plan.status) {
		case "set":
			return { now: executor.clocks?.now ?? new Date(), date: plan.date };
		case "inherit":
			return clocks;
		case "ask":
		case "error":
			return "unknown";
	}
}
