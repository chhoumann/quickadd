import { describe, expect, it } from "vitest";
import {
	CREATE_IF_NOT_FOUND_BOTTOM,
	CREATE_IF_NOT_FOUND_CURSOR,
	CREATE_IF_NOT_FOUND_ORDERED,
	CREATE_IF_NOT_FOUND_TOP,
} from "../../constants";
import type ICaptureChoice from "../../types/choices/ICaptureChoice";
import { describeLineOptions } from "./lineOptions";

const options = (overrides: Partial<ICaptureChoice["insertAfter"]> = {}): ICaptureChoice["insertAfter"] => ({
	enabled: true,
	after: "## Log",
	insertAtEnd: false,
	considerSubsections: false,
	createIfNotFound: false,
	createIfNotFoundLocation: CREATE_IF_NOT_FOUND_TOP,
	inline: false,
	replaceExisting: false,
	blankLineAfterMatchMode: "auto",
	...overrides,
});

describe("describeLineOptions", () => {
	it("says where a capture with nothing set lands", () => {
		expect(describeLineOptions(options())).toBe("Right after the line");
	});

	it("says how blank lines after the line are treated, when that was chosen", () => {
		expect(describeLineOptions(options({ blankLineAfterMatchMode: "skip" }))).toBe("Right after the line, past blank lines");
		expect(describeLineOptions(options({ blankLineAfterMatchMode: "none" }))).toBe("Right after the line, before blank lines");
	});

	it("says end of section, and its subsections when they count", () => {
		expect(describeLineOptions(options({ insertAtEnd: true }))).toBe("End of section");
		expect(describeLineOptions(options({ insertAtEnd: true, considerSubsections: true })))
			.toBe("End of section, after its subsections");
	});

	it("leaves out what the placement does not use", () => {
		// Blank lines are not consulted at the end of a section; subsections only there.
		expect(describeLineOptions(options({ insertAtEnd: true, blankLineAfterMatchMode: "skip" }))).toBe("End of section");
		expect(describeLineOptions(options({ considerSubsections: true }))).toBe("Right after the line");
	});

	it("says same line, and that it replaces the value", () => {
		expect(describeLineOptions(options({ inline: true }))).toBe("Same line");
		expect(describeLineOptions(options({ inline: true, replaceExisting: true }))).toBe("Same line, replacing its value");
		// Replace existing is only offered with inline insertion.
		expect(describeLineOptions(options({ replaceExisting: true }))).toBe("Right after the line");
	});

	it.each([
		[CREATE_IF_NOT_FOUND_TOP, "at the top"],
		[CREATE_IF_NOT_FOUND_BOTTOM, "at the bottom"],
		[CREATE_IF_NOT_FOUND_CURSOR, "at the cursor"],
		[CREATE_IF_NOT_FOUND_ORDERED, "in order"],
	])("says where a missing line is created: %s", (createIfNotFoundLocation, where) => {
		expect(describeLineOptions(options({ insertAtEnd: true, createIfNotFound: true, createIfNotFoundLocation })))
			.toBe(`End of section, creates the line ${where} if missing`);
	});

	it("says nothing about where a line would be created while that is off", () => {
		expect(describeLineOptions(options({ createIfNotFoundLocation: CREATE_IF_NOT_FOUND_BOTTOM }))).toBe("Right after the line");
	});
});
