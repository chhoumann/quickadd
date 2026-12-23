import { describe, it, expect, vi } from "vitest";
import { createMockApp, createFile } from "../../tests/helpers/formatters/captureFixtures";
import { createCaptureFormatterPlugin } from "../../tests/helpers/formatters/plugin";
import { createCaptureChoice } from "../types/choices/createChoice";
import { CaptureChoiceFormatter } from "./captureChoiceFormatter";
import { templaterParseTemplate } from "../utils/templaterIntegration";

vi.mock("../utils/templaterIntegration", async () => (await import("../../tests/helpers/formatters/mocks")).templaterIntegrationMock());
vi.mock("../main", async () => (await import("../../tests/helpers/formatters/mocks")).mainMock());

describe("Templater execution control", () => {
	it("should prevent double-execution of templater processing", async () => {
		const parse = vi.mocked(templaterParseTemplate);
		parse.mockImplementation(async (_app, content) => `rendered::${content}`);
		const formatter = new CaptureChoiceFormatter(createMockApp(), createCaptureFormatterPlugin());
		const input = "Hello <% tp.date.now %>";
		expect(await formatter.formatContentOnly(input)).toBe(input);
		expect(parse).not.toHaveBeenCalled();

		const choice = createCaptureChoice("test");
		choice.captureToActiveFile = false;
		const first = await formatter.formatContentWithFile(input, choice, "", createFile());
		expect(parse).toHaveBeenCalledTimes(1);
		expect(first.content).toBe(`rendered::${input}`);

		const second = await formatter.formatContentWithFile(input, choice, "", createFile());
		expect(parse).toHaveBeenCalledTimes(1);
		expect(second.content).toBe(input);
	});

	it("preserves empty-string output from Templater instead of pasting raw tags", async () => {
		const parse = vi.mocked(templaterParseTemplate);
		parse.mockResolvedValueOnce("");
		const formatter = new CaptureChoiceFormatter(createMockApp(), createCaptureFormatterPlugin());
		const choice = createCaptureChoice("exec-only");
		choice.captureToActiveFile = false;
		choice.prepend = true;

		const result = await formatter.formatContentWithFile(
			"<%* await tp.file.rename('Renamed') %>",
			choice,
			"# Note\n",
			createFile(),
		);

		expect(parse).toHaveBeenCalledTimes(1);
		expect(result.captureContent).toBe("");
		expect(result.content).toBe("# Note\n");
	});
});
