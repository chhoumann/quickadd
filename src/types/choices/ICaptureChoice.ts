import type IChoice from "./IChoice";
import type { AppendLinkOptions } from "../linkPlacement";
import type { FileOpeningSettings } from "../fileOpening";

export type BlankLineAfterMatchMode = "auto" | "skip" | "none";

export type PropertyListSort = "none" | "asc" | "desc";

export interface PropertyCapture {
	property: { kind: "named"; format: string } | { kind: "prompt" };
	action: "set" | "addToList";
	createIfMissing: boolean;
	sort: PropertyListSort;
}

/** How to derive a sort key from a section heading's text. */
export type SectionOrderBy =
	| "insertion"
	| "lexical"
	| "date"
	| "numeric"
	| "semver";
export type SectionOrderDirection = "asc" | "desc";
/** Where to rank EXISTING sibling headings whose text can't be parsed. */
export type UnparseableKeyPolicy = "bottom" | "top";

/**
 * Ordering descriptor for the "ordered" create-if-not-found location. A missing
 * insert-after heading is created at its sorted position among same-level
 * siblings. Read ONLY when `insertAfter.createIfNotFoundLocation === "ordered"`.
 */
export interface SectionOrdering {
	by: SectionOrderBy; // default "insertion"
	direction: SectionOrderDirection; // default "desc" (newest/highest on top)
	dateFormat?: string; // moment parse format, only when by === "date"
	unparseable?: UnparseableKeyPolicy; // default "bottom"; ranks EXISTING unparseable siblings
}

export default interface ICaptureChoice extends IChoice {
	propertyCapture?: PropertyCapture;
	captureTo: string;
	waitForSync?: boolean;
	syncTimeoutSeconds?: number;
	syncFailureAction?: "abort" | "proceed";
	copyToClipboardOnSyncFailure?: boolean;
	captureToActiveFile: boolean;
	captureToCanvasNodeId?: string;
	activeFileWritePosition?: "cursor" | "top" | "bottom";
	createFileIfItDoesntExist: {
		enabled: boolean;
		createWithTemplate: boolean;
		template: string;
	};
	format: { enabled: boolean; format: string };
	/**
		* Override whether editor selection should be used as the default {{VALUE}}.
		* Undefined means follow the global setting.
		*/
	useSelectionAsCaptureValue?: boolean;
	/** Capture to bottom of file (after current file content). */
	prepend: boolean;
	/** 
		* Configure link appending behavior.
		* - boolean: Legacy format for backward compatibility (true = enabled with default placement)
		* - AppendLinkOptions: New format with configurable placement options
		*/
	appendLink: boolean | AppendLinkOptions;
	/** Copy a link to the captured file after the capture runs. */
	copyLinkToClipboard?: boolean;
	task: boolean;
	/** Write the format once per non-blank line of {{VALUE}}. Undefined means off. */
	eachLine?: boolean;
	insertAfter: {
		enabled: boolean;
		after: string;
		insertAtEnd: boolean;
		considerSubsections: boolean;
		createIfNotFound: boolean;
		createIfNotFoundLocation: string;
		inline?: boolean;
		replaceExisting?: boolean;
		blankLineAfterMatchMode?: BlankLineAfterMatchMode;
		/**
			* Sort descriptor for the "ordered" create-if-not-found location. Read ONLY
			* when `createIfNotFoundLocation === "ordered"`. Absent for every other
			* location, so existing choices round-trip byte-identically.
			*/
		orderBy?: SectionOrdering;
		/**
			* When true (the "Choose heading when capturing" option of "After line…"), the
			* insert-after target is chosen at capture time from a dropdown of the target
			* note's headings instead of the static `after` text. Resolved fresh each run and
			* applied via a formatter override; never persisted back into `after`. Undefined ⇒
			* false (no migration).
			*/
		promptHeading?: boolean;
	};
	insertBefore?: {
		enabled: boolean;
		before: string;
		createIfNotFound: boolean;
		createIfNotFoundLocation: string;
	};
	newLineCapture: {
		enabled: boolean;
		direction: "above" | "below";
	};
	openFile: boolean;
	fileOpening: FileOpeningSettings;
	templater?: {
		afterCapture?: "none" | "wholeFile";
	};
}

export function parsePropertyCapture(input: unknown): PropertyCapture {
	const sort = input && typeof input === "object" && "sort" in input ? input.sort : "none";
	if (
		!input || typeof input !== "object" ||
		!("property" in input) || !input.property ||
		typeof input.property !== "object" || !("kind" in input.property) ||
		!("action" in input) || (input.action !== "set" && input.action !== "addToList") ||
		!("createIfMissing" in input) || typeof input.createIfMissing !== "boolean" ||
		(sort !== "none" && sort !== "asc" && sort !== "desc")
	) {
		throw new Error("Invalid property capture settings. Choose a property and action in the Capture settings.");
	}
	const property = input.property;
	const options: Omit<PropertyCapture, "property"> = { action: input.action, createIfMissing: input.createIfMissing, sort };
	if (property.kind === "prompt") {
		return { property: { kind: "prompt" }, ...options };
	}
	if (property.kind === "named" && "format" in property && typeof property.format === "string") {
		return { property: { kind: "named", format: property.format }, ...options };
	}
	throw new Error("Invalid property capture selector.");
}
