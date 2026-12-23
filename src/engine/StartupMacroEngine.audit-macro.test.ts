import { createChoiceExecutor } from "../../tests/helpers/createChoiceExecutor";
import { describe, expect, it, vi, beforeEach } from "vitest";

// log.logError shows a Notice via GuiLogger; keep it quiet/inspectable in tests.
const logErrorMock = vi.fn();
vi.mock("../logger/logManager", () => ({
	log: {
		logError: (...args: unknown[]) => logErrorMock(...args),
		logWarning: vi.fn(),
		logMessage: vi.fn(),
	},
}));

import { StartupMacroEngine } from "./StartupMacroEngine";
import type IChoice from "../types/choices/IChoice";
import type IMacroChoice from "../types/choices/IMacroChoice";
import type { IChoiceExecutor } from "../IChoiceExecutor";

function makeStartupMacro(name: string): IMacroChoice {
	return {
		name,
		id: `${name}-id`,
		type: "Macro",
		command: false,
		runOnStartup: true,
		macro: { name, id: `${name}-macro`, commands: [] },
	} as IMacroChoice;
}

describe("StartupMacroEngine error isolation", () => {
	beforeEach(() => {
		logErrorMock.mockReset();
	});

	it("runs the macros set to run on startup, in folders too, and nothing else", async () => {
		const execute = vi.fn<IChoiceExecutor["execute"]>().mockResolvedValue(undefined);
		const manual = { ...makeStartupMacro("manual"), runOnStartup: false };
		const template = { id: "t", name: "template", type: "Template", command: false, runOnStartup: true } as unknown as IChoice;
		const folder = { id: "f", name: "folder", type: "Multi", command: false, collapsed: false, choices: [makeStartupMacro("nested"), manual] } as IChoice;

		await new StartupMacroEngine([manual, template, folder, makeStartupMacro("top")], { ...createChoiceExecutor(), execute }).run();

		expect(execute.mock.calls.map(([choice]) => choice.name)).toEqual(["nested", "top"]);
	});

	it("continues running later startup macros after one throws", async () => {
		const execute = vi.fn<IChoiceExecutor["execute"]>()
			.mockResolvedValueOnce(undefined) // first macro succeeds
			.mockRejectedValueOnce(new Error("boom")) // second macro throws
			.mockResolvedValueOnce(undefined); // third macro should still run

		const choices: IChoice[] = [
			makeStartupMacro("first"),
			makeStartupMacro("second"),
			makeStartupMacro("third"),
		];

		const choiceExecutor: IChoiceExecutor = { ...createChoiceExecutor(), execute };

		const engine = new StartupMacroEngine(choices, choiceExecutor);

		// Must not reject even though the second macro throws.
		await expect(engine.run()).resolves.toBeUndefined();

		expect(execute.mock.calls.map(([choice]) => choice.name)).toEqual([
			"first",
			"second",
			"third",
		]);
		// The failure is reported (Notice) naming the failing macro.
		expect(logErrorMock).toHaveBeenCalledTimes(1);
		const reported = String(logErrorMock.mock.calls[0][0]);
		expect(reported).toContain("second");
	});
});
