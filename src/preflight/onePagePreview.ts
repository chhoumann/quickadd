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

/** Where the form's answers will write, such as the note a Template creates. */
export type DestinationPreview = {
	path: string;
	error?: string;
};

/**
 * Adds the footer line naming the destination, and returns what updates it.
 * The path sits in an isolated left-to-right run inside a right-to-left box, so
 * a long path loses its start to the ellipsis and keeps the note name.
 */
export function createDestinationPreview(parent: HTMLElement): (preview: DestinationPreview | null) => void {
	const container = parent.createDiv({ cls: "qa-onepage-destination-preview qa-hidden" });
	container.createSpan({ cls: "qa-visually-hidden", text: "Destination: " });
	container.createSpan({ cls: "qa-onepage-destination-arrow", text: "→" }).setAttribute("aria-hidden", "true");
	const pathEl = container.createSpan({ cls: "qa-onepage-destination-path" }).createEl("bdi");
	return (preview) => {
		const path = preview?.path ?? "";
		container.toggleClass("qa-hidden", path === "");
		container.toggleClass("is-error", Boolean(preview?.error));
		pathEl.setText(path);
		container.setAttribute("title", preview?.error ? `${path}\n${preview.error}` : path);
	};
}
