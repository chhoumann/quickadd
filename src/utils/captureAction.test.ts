import { describe, expect, it } from "vitest";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import {
	isCursorWritePosition,
	resolveCaptureTextWritePosition,
	resolveCaptureWritePosition,
	toCaptureAction,
	toCliWritePosition,
	toWritePosition,
	withoutCursorPosition,
} from "./captureAction";
import { createCaptureChoice } from "../types/choices/createChoice";

describe("resolveCaptureTextWritePosition / toCaptureAction", () => {
	const createChoice = (overrides: Partial<ICaptureChoice> = {}): ICaptureChoice => ({
		id: "test",
		name: "Test Choice",
		type: "Capture",
		command: false,
		captureTo: "",
		captureToActiveFile: false,
		activeFileWritePosition: "cursor",
		createFileIfItDoesntExist: { enabled: false, createWithTemplate: false, template: "" },
		format: { enabled: false, format: "" },
		prepend: false,
		appendLink: false,
		task: false,
		insertAfter: { enabled: false, after: "", insertAtEnd: false, considerSubsections: false, createIfNotFound: false, createIfNotFoundLocation: "" },
		newLineCapture: { enabled: false, direction: "below" },
		openFile: false,
		fileOpening: { location: "tab", direction: "vertical", mode: "default", focus: true },
		...overrides,
	});
	const actionOf = (choice: ICaptureChoice) => toCaptureAction(resolveCaptureTextWritePosition(choice));

	it("returns 'currentLine' when captureToActiveFile is true and no other options", () => {
		const choice = createChoice({ captureToActiveFile: true });
		expect(actionOf(choice)).toBe("currentLine");
	});

	it("returns 'insertAfter' when insertAfter is enabled", () => {
		const choice = createChoice({ insertAfter: { enabled: true, after: "heading", insertAtEnd: false, considerSubsections: false, createIfNotFound: false, createIfNotFoundLocation: "" } });
		expect(actionOf(choice)).toBe("insertAfter");
	});

	it("returns 'insertBefore' when insertBefore is enabled", () => {
		const choice = createChoice({
			insertBefore: {
				enabled: true,
				before: "heading",
				createIfNotFound: false,
				createIfNotFoundLocation: "",
			},
		});
		expect(actionOf(choice)).toBe("insertBefore");
	});

	it("returns 'bottom' when the legacy prepend flag is set", () => {
		const choice = createChoice({ prepend: true });
		expect(actionOf(choice)).toBe("bottom");
	});

	it("returns 'top' by default", () => {
		const choice = createChoice();
		expect(actionOf(choice)).toBe("top");
	});

	it("treats legacy active-file prepend as a bottom write", () => {
		const choice = createChoice({ captureToActiveFile: true, prepend: true });
		expect(actionOf(choice)).toBe("bottom");
	});

	it("puts a bottom write ahead of insertAfter, as the formatter places it", () => {
		const choice = createChoice({
			prepend: true,
			insertAfter: { enabled: true, after: "heading", insertAtEnd: false, considerSubsections: false, createIfNotFound: false, createIfNotFoundLocation: "" },
		});
		expect(actionOf(choice)).toBe("bottom");
	});

	it("puts a bottom write ahead of insertBefore, as the formatter places it", () => {
		const choice = createChoice({
			prepend: true,
			insertBefore: {
				enabled: true,
				before: "heading",
				createIfNotFound: false,
				createIfNotFoundLocation: "",
			},
		});
		expect(actionOf(choice)).toBe("bottom");
	});

	it("returns 'newLineAbove' when newLineCapture is enabled with above direction", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			newLineCapture: { enabled: true, direction: "above" },
		});
		expect(actionOf(choice)).toBe("newLineAbove");
	});

	it("returns 'newLineBelow' when newLineCapture is enabled with below direction", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			newLineCapture: { enabled: true, direction: "below" },
		});
		expect(actionOf(choice)).toBe("newLineBelow");
	});

	it("prioritizes newLineCapture over currentLine when both could apply", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			newLineCapture: { enabled: true, direction: "below" },
		});
		expect(actionOf(choice)).toBe("newLineBelow");
	});

	it("returns 'activeFileTop' when capturing to active file with write position set to top", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			activeFileWritePosition: "top",
		});
		expect(actionOf(choice)).toBe("activeFileTop");
	});

	it("returns 'currentLine' when capturing to active file with default cursor position", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			activeFileWritePosition: "cursor",
		});
		expect(actionOf(choice)).toBe("currentLine");
	});

	it("returns 'bottom' when capturing to active file at bottom", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			activeFileWritePosition: "bottom",
		});
		expect(actionOf(choice)).toBe("bottom");
	});

	it("prioritizes 'activeFileTop' over the default append action when eligible", () => {
		const choice = createChoice({
			captureToActiveFile: true,
			activeFileWritePosition: "top",
			prepend: false,
			insertAfter: { enabled: false, after: "", insertAtEnd: false, considerSubsections: false, createIfNotFound: false, createIfNotFoundLocation: "" },
		});
		expect(actionOf(choice)).toBe("activeFileTop");
	});
});

describe("resolveCaptureWritePosition / toWritePosition / toCliWritePosition", () => {
	const capture = (overrides: Partial<ICaptureChoice>): ICaptureChoice =>
		Object.assign(createCaptureChoice("Test"), overrides);

	it.each([
		["legacy prepend on a fixed file", { prepend: true }, "bottom", "bottom"],
		["plain fixed file", {}, "top", "top"],
		["active file with no position", { captureToActiveFile: true }, "top", "cursor"],
		["legacy prepend on the active file", { captureToActiveFile: true, prepend: true }, "bottom", "bottom"],
		["active file top", { captureToActiveFile: true, activeFileWritePosition: "top" as const }, "activeTop", "top"],
		["new line above on the active file", { captureToActiveFile: true, newLineCapture: { enabled: true, direction: "above" as const } }, "newLineAbove", "newLineAbove"],
		["property capture over everything", { prepend: true, propertyCapture: { property: { kind: "prompt" as const }, action: "set" as const, createIfMissing: true, sort: "none" as const } }, "property", "property"],
	])("resolves %s", (_label, overrides, expectedBuilder, expectedCli) => {
		const resolved = resolveCaptureWritePosition(capture(overrides));
		expect(toWritePosition(resolved)).toBe(expectedBuilder);
		expect(toCliWritePosition(resolved)).toBe(expectedCli);
	});

	it.each([
		["a bottom write ahead of a line target, as the formatter does", { prepend: true }, "insertBefore", "bottom"],
		["insert-after ahead of insert-before", {}, "both", "after"],
		["a line target ahead of an active-file new-line flag", { captureToActiveFile: true, newLineCapture: { enabled: true, direction: "above" as const } }, "insertAfter", "after"],
	])("reports %s", (_label, overrides, lineTarget, expected) => {
		const choice = capture(overrides);
		if (lineTarget !== "insertBefore") choice.insertAfter.enabled = true;
		if (lineTarget !== "insertAfter") choice.insertBefore = { enabled: true, before: "## End", createIfNotFound: false, createIfNotFoundLocation: "top" };
		const resolved = resolveCaptureWritePosition(choice);
		expect(toWritePosition(resolved)).toBe(expected);
		expect(toCliWritePosition(resolved)).toBe(expected);
	});

	it("ignores a new-line flag on a fixed file, as the runtime does", () => {
		const choice = capture({ newLineCapture: { enabled: true, direction: "above" } });
		const resolved = resolveCaptureWritePosition(choice);
		expect(resolved).toEqual({ kind: "top", activeFile: false });
		expect(toWritePosition(resolved)).toBe("top");
		expect(toCliWritePosition(resolved)).toBe("top");
	});
});

describe("resolveCaptureWritePosition invariants across all 384 flag combinations", () => {
	const PROPERTY_CONFIG: NonNullable<ICaptureChoice["propertyCapture"]> = {
		property: { kind: "named", format: "status" },
		action: "set",
		createIfMissing: true,
		sort: "none",
	};

	const activePositions: Array<ICaptureChoice["activeFileWritePosition"]> = [
		undefined,
		"cursor",
		"top",
		"bottom",
	];
	const newLineModes: Array<ICaptureChoice["newLineCapture"]> = [
		{ enabled: false, direction: "below" },
		{ enabled: true, direction: "above" },
		{ enabled: true, direction: "below" },
	];

	function allFlagCombinations(): ICaptureChoice[] {
		const cases: ICaptureChoice[] = [];
		for (const propertyCapture of [undefined, PROPERTY_CONFIG]) {
			for (const captureToActiveFile of [false, true]) {
				for (const activeFileWritePosition of activePositions) {
					for (const prepend of [false, true]) {
						for (const insertAfterEnabled of [false, true]) {
							for (const insertBeforeEnabled of [false, true]) {
								for (const newLineCapture of newLineModes) {
									const choice: ICaptureChoice = createCaptureChoice("Matrix");
									choice.propertyCapture = propertyCapture;
									choice.captureToActiveFile = captureToActiveFile;
									choice.activeFileWritePosition = activeFileWritePosition;
									choice.prepend = prepend;
									choice.insertAfter = {
										...choice.insertAfter,
										enabled: insertAfterEnabled,
										after: "## Log",
									};
									choice.insertBefore = {
										enabled: insertBeforeEnabled,
										before: "## Later",
										createIfNotFound: false,
										createIfNotFoundLocation: "top",
									};
									choice.newLineCapture = newLineCapture;
									cases.push(choice);
								}
							}
						}
					}
				}
			}
		}
		return cases;
	}

	const ALL_CASES = allFlagCombinations();

	it("covers all 384 flag combinations", () => {
		expect(ALL_CASES).toHaveLength(384);
	});

	it("property capture unconditionally overrides every text placement flag", () => {
		for (const choice of ALL_CASES) {
			const resolved = resolveCaptureWritePosition(choice);
			if (choice.propertyCapture) {
				expect(resolved).toEqual({ kind: "property", propertyCapture: PROPERTY_CONFIG });
				expect(toWritePosition(resolved)).toBe("property");
				expect(toCliWritePosition(resolved)).toBe("property");
				expect(isCursorWritePosition(resolved)).toBe(false);
			} else {
				expect(resolved.kind).not.toBe("property");
			}
		}
	});

	it("cursor write positions require captureToActiveFile and no line target, and withoutCursorPosition always clears them", () => {
		for (const choice of ALL_CASES) {
			const resolved = resolveCaptureWritePosition(choice);
			if (isCursorWritePosition(resolved)) {
				expect(choice.propertyCapture).toBeUndefined();
				expect(choice.captureToActiveFile).toBe(true);
				expect(choice.insertAfter.enabled).toBe(false);
				expect(choice.insertBefore?.enabled).toBe(false);

				const fallback = resolveCaptureWritePosition(withoutCursorPosition(choice));
				expect(isCursorWritePosition(fallback)).toBe(false);
				expect(fallback.kind).toBe(
					choice.prepend || choice.activeFileWritePosition === "bottom" ? "bottom" : "top",
				);
			}
		}
	});

	it("never lets insertBefore win when insertAfter is enabled, and never lets a line target beat a bottom write", () => {
		for (const choice of ALL_CASES) {
			const resolved = resolveCaptureWritePosition(choice);
			if (resolved.kind === "insertBefore") {
				expect(choice.insertAfter.enabled).toBe(false);
				expect(choice.insertBefore?.enabled).toBe(true);
				expect(choice.prepend).toBe(false);
				expect(choice.captureToActiveFile && choice.activeFileWritePosition === "bottom").toBe(false);
			}
			if (resolved.kind === "insertAfter") {
				expect(choice.insertAfter.enabled).toBe(true);
				expect(choice.prepend).toBe(false);
				expect(choice.captureToActiveFile && choice.activeFileWritePosition === "bottom").toBe(false);
			}
		}
	});

	it("keeps CLI labels unambiguous while preserving the builder dropdown's active-file conventions", () => {
		for (const choice of ALL_CASES) {
			const resolved = resolveCaptureWritePosition(choice);
			const builderPos = toWritePosition(resolved);
			const cliPos = toCliWritePosition(resolved);

			if (resolved.kind === "currentLine") {
				expect(builderPos).toBe("top");
				expect(cliPos).toBe("cursor");
				expect(toCaptureAction(resolved)).toBe("currentLine");
			} else if (resolved.kind === "top") {
				expect(resolved.activeFile).toBe(choice.captureToActiveFile);
				expect(builderPos).toBe(choice.captureToActiveFile ? "activeTop" : "top");
				expect(cliPos).toBe("top");
				expect(toCaptureAction(resolved)).toBe(choice.captureToActiveFile ? "activeFileTop" : "top");
			} else if (resolved.kind === "newLine") {
				const dir = choice.newLineCapture.direction === "above" ? "newLineAbove" : "newLineBelow";
				expect(builderPos).toBe(dir);
				expect(cliPos).toBe(dir);
				expect(toCaptureAction(resolved)).toBe(dir);
			} else if (resolved.kind === "insertAfter") {
				expect(resolved.insertAfter).toBe(choice.insertAfter);
				expect(builderPos).toBe("after");
				expect(cliPos).toBe("after");
				expect(toCaptureAction(resolved)).toBe("insertAfter");
			} else if (resolved.kind === "insertBefore") {
				expect(resolved.insertBefore).toBe(choice.insertBefore);
				expect(builderPos).toBe("before");
				expect(cliPos).toBe("before");
				expect(toCaptureAction(resolved)).toBe("insertBefore");
			} else if (resolved.kind === "bottom") {
				expect(builderPos).toBe("bottom");
				expect(cliPos).toBe("bottom");
				expect(toCaptureAction(resolved)).toBe("bottom");
			}
		}
	});
});
