import {
	CREATE_IF_NOT_FOUND_BOTTOM,
	CREATE_IF_NOT_FOUND_CURSOR,
	CREATE_IF_NOT_FOUND_ORDERED,
} from "../../constants";
import type ICaptureChoice from "../../types/choices/ICaptureChoice";

type InsertAfter = ICaptureChoice["insertAfter"];

/**
 * What an "After line" capture's line options are set to, as the line the
 * builder shows on the row that keeps them out of the way: nothing set there
 * is hidden from someone who never opens it.
 */
export function describeLineOptions(insertAfter: InsertAfter): string {
	const parts: string[] = [placement(insertAfter)];
	if (insertAfter.createIfNotFound) parts.push(`creates the line ${createdWhere(insertAfter)}`);
	const line = parts.join(", ");
	return line.charAt(0).toUpperCase() + line.slice(1);
}

function placement(insertAfter: InsertAfter): string {
	if (insertAfter.inline) {
		return insertAfter.replaceExisting ? "same line, replacing its value" : "same line";
	}
	if (insertAfter.insertAtEnd) {
		return insertAfter.considerSubsections ? "end of section, after its subsections" : "end of section";
	}
	const blank = { skip: ", past blank lines", none: ", before blank lines" } as const;
	const mode = insertAfter.blankLineAfterMatchMode;
	return `right after the line${mode === "skip" || mode === "none" ? blank[mode] : ""}`;
}

function createdWhere(insertAfter: InsertAfter): string {
	switch (insertAfter.createIfNotFoundLocation) {
		case CREATE_IF_NOT_FOUND_BOTTOM:
			return "at the bottom if missing";
		case CREATE_IF_NOT_FOUND_CURSOR:
			return "at the cursor if missing";
		case CREATE_IF_NOT_FOUND_ORDERED:
			return "in order if missing";
		default:
			return "at the top if missing";
	}
}
