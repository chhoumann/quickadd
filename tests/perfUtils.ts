import { describe, it } from "vitest";

const runPerfTests = process.env.RUN_PERF_TESTS === "1" || process.env.RUN_PERF_TESTS === "true";

export const describePerf = runPerfTests ? describe : describe.skip;
export const itPerf = runPerfTests ? it : it.skip;
