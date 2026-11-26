import { setIcon } from "obsidian";
import type { PreviewDiagnostic } from "src/formatters/previewDiagnostics";

export type PreviewRow = {
	label: string;
	text: string;
	diagnostics: readonly PreviewDiagnostic[];
};


export function renderOnePagePreview(container: HTMLElement, rows: readonly PreviewRow[]): void {
	container.empty();
	container.toggleClass("qa-hidden", rows.length === 0);

	for (const row of rows) {
		const errors = row.diagnostics.filter((d) => d.severity === "error");
		const unresolved = errors.some((d) => d.kind !== "path");
		const label = unresolved
			? "Unresolved"
			: errors.length > 0
				? "Won't be created"
				: row.label;

		const rowEl = container.createDiv({
			cls: "qa-onepage-preview-row",
		});
		rowEl.createDiv({ text: `${label}:`, cls: "qa-preview-key" });
		const valueEl = rowEl.createDiv({
			text: row.text,
			cls: "qa-preview-val",
		});
		valueEl.setAttribute("title", row.text);

		for (const diagnostic of row.diagnostics) {
			const issueEl = container.createDiv({
				cls: "qa-preview-issue",
			});
			issueEl.toggleClass(
				"qa-preview-issue--error",
				diagnostic.severity === "error",
			);
			issueEl.createSpan({
				cls: "qa-visually-hidden",
				text: diagnostic.severity === "error" ? "Error: " : "Warning: ",
			});
			issueEl.appendText(diagnostic.message);
			issueEl.setAttribute("title", diagnostic.message);
		}
	}
}

export type DestinationPreviewSegment = {
	text: string;
	placeholder?: boolean;
};

/** Where the form's answers will write, such as the note a Template creates. */
export type DestinationPreview = {
	path: string;
	segments?: DestinationPreviewSegment[];
	error?: string;
};

/**
 * Adds a quiet, borderless destination caption above the footer buttons.
 * The path sits in an isolated left-to-right run inside a right-to-left box, so
 * a long path loses its start to the ellipsis and keeps the note name.
 */
export function createDestinationPreview(
	parent: HTMLElement,
	kind: "create" | "capture" = "create",
): (preview: DestinationPreview | null) => void {
	const container = parent.createDiv({ cls: "qa-onepage-destination-preview qa-hidden" });
	container.createSpan({ cls: "qa-visually-hidden", text: "Destination: " });
	const iconEl = container.createSpan({ cls: "qa-onepage-destination-icon" });
	iconEl.setAttribute("aria-hidden", "true");
	try {
		setIcon(iconEl, kind === "capture" ? "file-input" : "file-plus");
	} catch {
		// In jsdom tests without a full icon stub, leave the icon span empty.
	}
	const pathEl = container.createSpan({ cls: "qa-onepage-destination-path" }).createEl("bdi");
	return (preview) => {
		const path = preview?.path ?? "";
		container.toggleClass("qa-hidden", path === "");
		container.toggleClass("is-error", Boolean(preview?.error));
		pathEl.empty();
		if (preview?.segments && preview.segments.length > 0) {
			for (const segment of preview.segments) {
				if (segment.placeholder) {
					pathEl.createSpan({ cls: "qa-onepage-destination-placeholder", text: segment.text });
				} else {
					pathEl.appendText(segment.text);
				}
			}
		} else {
			pathEl.setText(path);
		}
		container.setAttribute("title", preview?.error ? `${path}\n${preview.error}` : path);
	};
}
