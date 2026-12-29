import { OnePageFieldRenderer, SKIP_EMPTY_LABEL, type FieldControl } from "./OnePageFieldRenderer";
import {
	ButtonComponent,
	Modal,
	Notice,
	Platform,
	Setting,
	TextComponent,
	debounce,
	type App,
} from "obsidian";
import { InputPromptPeek } from "src/gui/promptPeek/InputPromptPeek";
import {
	applyCompactPromptChrome,
	stylePeekButton,
} from "src/gui/promptPeek/stylePeekButton";
import { PEEK_SHORTCUT_KEY } from "src/gui/promptShortcuts";
import { PromptPreview } from "src/gui/GenericInputPrompt/PromptPreview";
import { attachPromptSuggester } from "src/gui/suggesters/attachPromptSuggester";
import { vaultSuggestions } from "src/gui/suggesters/vaultSuggestions";
import type { InputPromptSuggest } from "src/types/inputPrompt";
import { canResolve, type FieldGroup, type FieldRequirement } from "./fieldRequirements";
import { DependentFields } from "./DependentFields";
import { storeFormAnswers } from "./formAnswers";
import type { ImagePasteHandle } from "src/gui/imagePasteHandler";
import { attachImagePasteHandler } from "src/gui/imagePasteHandler";
import { promptCancelled } from "../errors/UserCancelError";
import { renderOnePagePreview, type PreviewRow } from "./onePagePreview";
export type { PreviewRow } from "./onePagePreview";
import { NoteDiscoveryInputSuggest } from "src/gui/suggesters/NoteDiscoveryInputSuggest";
import { createTemplateNoteSelection, type TemplateNoteSelection } from "src/utils/templateNoteDiscovery";
import { acceptsDiscoverySelection, resolveDiscoveryFieldRequirement, type DiscoveryFormConfig, type DiscoveryNoteField } from "./discoveryFormPlan";
import { existingNoteActionVerb } from "src/template/fileExistsPolicy";
import { DEFAULT_ONE_PAGE_FORM_TITLE, type OnePageFormHeader } from "./formHeader";

type OnePageFreeTextField = {
	id: string;
	el: HTMLInputElement | HTMLTextAreaElement;
	preview?: PromptPreview;
};

type RequirementRun = {
	group: FieldGroup | undefined;
	fields: FieldRequirement[];
};

function groupRequirements(requirements: FieldRequirement[]): RequirementRun[] {
	const runs: RequirementRun[] = [];
	for (const field of requirements) {
		const last = runs.at(-1);
		if (last && last.group?.id === field.group?.id) {
			last.fields.push(field);
		} else {
			runs.push({ group: field.group, fields: [field] });
		}
	}
	return runs;
}

function hasMultipleGroups(requirements: FieldRequirement[]): boolean {
	const ids = new Set<string>();
	for (const field of requirements) {
		if (field.group) ids.add(field.group.id);
	}
	return ids.size >= 2;
}

type PreviewComputer = (
	values: Record<string, unknown>,
) => Promise<PreviewRow[]> | PreviewRow[];

export interface OnePageInputModalOptions extends OnePageFormHeader {
	computePreview?: PreviewComputer;
	discoveryForm?: DiscoveryFormConfig;
}


function controlDefinition(requirement: FieldRequirement): string {
	return JSON.stringify(Object.entries(requirement)
		.filter(([key, value]) => value !== undefined && !["id", "group", "optional", "pathContext", "runtimeOnly", "renderOption"].includes(key))
		.sort(([a], [b]) => a.localeCompare(b)));
}

export class OnePageInputModal extends Modal {
	private readonly requirements: FieldRequirement[];
	private readonly initialValues: Map<string, string>;
	/** What the run knew before the form opened. */
	private readonly runVariables: ReadonlyMap<string, unknown>;
	private readonly result = new Map<string, string>();
	public readonly multiSelections = new Map<string, string[]>();
	public readonly fileSelections = new Map<string, string[]>();
	public readonly discoverySelections = new Map<string, TemplateNoteSelection>();
	private readonly discoverySuggesters: NoteDiscoveryInputSuggest[] = [];
	private readonly fieldElements = new Map<string, HTMLElement[]>();
	private readonly fieldAnchors = new Map<string, Comment>();
	private readonly fieldControls = new Map<FieldRequirement, FieldControl>();
	private readonly dependents = new DependentFields({
		fields: () => this.requirements.filter(({ id }) => this.isAsked(id)),
		answers: () => {
			const answers = new Map(this.runVariables);
			storeFormAnswers(answers, this.activeRequirements, this.collectAnswers(), this.picksOf);
			return answers;
		},
		show: (field) => this.showOffer(field),
	});
	private readonly discoveryInputs = new Map<string, {
		input: HTMLInputElement;
		select: (selection: TemplateNoteSelection) => void;
		resolve: () => TemplateNoteSelection;
	}>();
	// Date fields whose current (non-blank) text failed to parse.
	private readonly dateParseErrors = new Set<string>();
	private readonly computePreview?: PreviewComputer;
	private readonly discoveryForm?: DiscoveryFormConfig;
	private readonly formTitle: string;
	private readonly formDescription?: string;
	private previewContainerEl: HTMLElement | null = null;
	/** Monotonic guard so a slow preview pass cannot commit over a newer one. */
	private previewToken = 0;
	private updatePreviewDebounced: () => void;
	private settled = false;
	private readonly imagePasteHandles = new Map<FieldRequirement, ImagePasteHandle>();
	private readonly imagePasteInputs = new Map<FieldRequirement, HTMLInputElement | HTMLTextAreaElement>();
	private readonly freeTextFields: OnePageFreeTextField[] = [];
	private freeTextSuggestions?: InputPromptSuggest[];
	private lastFocusedFreeText: OnePageFreeTextField | undefined;
	private readonly peek: InputPromptPeek;

	public waitForClose: Promise<Record<string, string>>;
	private resolvePromise!: (values: Record<string, string>) => void;
	private rejectPromise!: (reason?: unknown) => void;

	constructor(
		app: App,
		requirements: FieldRequirement[],
		initial?: Map<string, unknown>,
		options?: OnePageInputModalOptions,
	) {
		super(app);
		this.computePreview = options?.computePreview;
		this.discoveryForm = options?.discoveryForm;
		this.formTitle = options?.title?.trim() || DEFAULT_ONE_PAGE_FORM_TITLE;
		this.formDescription = options?.description?.trim() || undefined;
		this.requirements = requirements.map((requirement) => ({ ...requirement }));
		this.updateFieldMetadata();
		this.runVariables = new Map(initial);
		this.initialValues = new Map<string, string>();
		initial?.forEach((v, k) => {
			if (typeof v === "string") this.initialValues.set(k, v);
		});

		this.updatePreviewDebounced = debounce(
			this.updatePreviews.bind(this),
			150,
			true,
		);
		this.peek = new InputPromptPeek({
			app,
			title: this.formTitle,
			containerEl: this.containerEl,
			scope: this.scope,
			getField: () => this.insertTarget()?.el,
			getValue: () => this.insertTarget()?.el.value ?? "",
			setValue: (value) => {
				const target = this.insertTarget();
				if (!target) return;
				this.result.set(target.id, value);
				target.preview?.update();
				this.answersChanged();
			},
			persistDraft: () => {},
			markDraftChanged: () => {
				const target = this.insertTarget();
				if (!target) return;
				this.result.set(target.id, target.el.value);
				this.answersChanged();
			},
			close: () => this.close(),
		});

		this.waitForClose = new Promise<Record<string, string>>(
			(resolve, reject) => {
				this.resolvePromise = resolve;
				this.rejectPromise = reject;
			},
		);

		this.display();
		this.open();
	}

	private display() {
		this.containerEl.addClass("quickAddModal", "onePageInputModal");
		applyCompactPromptChrome(this.containerEl);
		if (this.discoveryForm) this.containerEl.addClass("qa-discovery-form");
		this.contentEl.empty();

		this.contentEl.createEl("h2", { text: this.formTitle, cls: "qa-onepage-title" });
		if (this.formDescription) {
			this.contentEl.createEl("p", { text: this.formDescription, cls: "qa-onepage-description" });
		}

		// Created empty before the fields, so it sits between the title and the
		// first input. No "Preview" heading: each row carries its own label.
		if (this.computePreview) {
			this.previewContainerEl = this.contentEl.createDiv();
			this.previewContainerEl.addClass("qa-onepage-preview", "qa-hidden");
		}

		if (hasMultipleGroups(this.requirements)) {
			for (const run of groupRequirements(this.requirements)) {
				if (run.group && !(this.discoveryForm && run.fields.length === 1 && run.fields[0].label === run.group.label)) {
					this.contentEl.createEl("h3", {
						text: run.group.label,
						cls: "qa-onepage-section",
					});
				}
				for (const req of run.fields) this.renderField(req);
			}
		} else {
			this.requirements.forEach((req) => this.renderField(req));
		}
		this.updateFieldVisibility(false);
		this.dependents.refresh();

		// After the fields: renderField populates `this.result`, so an earlier
		// pass would flash stand-ins over prefilled answers.
		if (this.computePreview) void this.updatePreviews();

		// A sibling of the fields rather than their last row, so Submit stays in
		// view however long the form is.
		this.modalEl.addClass("qa-has-modal-footer");
		const buttonBar = this.modalEl.createDiv({
			cls: "qa-prompt-actions qa-modal-footer",
		});
		const primary = buttonBar.createDiv({
			cls: "qa-prompt-actions-primary",
		});
		new ButtonComponent(primary)
			.setButtonText("Submit")
			.setCta()
			.onClick(() => this.submit());
		new ButtonComponent(primary)
			.setButtonText("Cancel")
			.onClick(() => this.cancel());
		const secondary = buttonBar.createDiv({
			cls: "qa-prompt-actions-secondary",
		});
		stylePeekButton(
			new ButtonComponent(secondary)
				.setButtonText("Peek at note")
				.onClick(() => this.peek.peek()),
		);
	}

	// Obsidian focuses the modal's first focusable element after onOpen. When the
	// first field is a picker holding a provided pick, that is the pick's
	// remove button: typing goes nowhere and Enter drops the pick. Start at the
	// first field without a pick instead, usually the capture text. An
	// empty picker is that field itself.
	open() {
		super.open();
		if (!this.modalEl.ownerDocument.activeElement?.matches(".qa-onepage-file-picker__remove, .qa-onepage-multi-suggester__remove")) return;
		const controls = Array.from(this.contentEl.querySelectorAll<HTMLElement>("input, textarea, select"))
			.filter((control) => !control.closest("[hidden]") && !control.matches(":disabled"));
		const unpicked = controls.find((control) =>
			!control.closest(".qa-onepage-file-picker, .qa-onepage-multi-suggester")
				?.querySelector(".qa-onepage-file-picker__chip, .qa-onepage-multi-suggester__chip"));
		(unpicked ?? controls[0])?.focus();
	}

	onOpen() {
		this.peek.onHostOpened();

		// Mod+Enter submits without reaching for the mouse. Guarded because the
		// test mock's Modal has no scope.
		const scope = (
			this as unknown as {
				scope?: {
					register?: (
						mods: string[],
						key: string,
						cb: () => boolean,
					) => void;
				};
			}
		).scope;
		if (typeof scope?.register === "function") {
			scope.register(["Mod"], "Enter", () => {
				this.submit();
				return false;
			});
			scope.register(["Mod", "Shift"], PEEK_SHORTCUT_KEY, () => {
				this.peek.peek();
				return false;
			});
		}
	}

	private renderField(req: FieldRequirement) {
		const before = new Set(this.contentEl.children);
		const note = this.discoveryForm?.notes.find((field) => field.id === req.id);
		if (note) this.renderNoteField(note);
		else this.renderFieldControl(req);
		const elements = Array.from(this.contentEl.children)
			.filter((element): element is HTMLElement => element.instanceOf(HTMLElement) && !before.has(element));
		this.fieldElements.set(req.id, elements);
		if (!note) {
			this.controlFor(req).elements = elements;
			let anchor = this.fieldAnchors.get(req.id);
			if (!anchor) {
				anchor = this.contentEl.ownerDocument.createComment(req.id);
				this.contentEl.append(anchor);
				this.fieldAnchors.set(req.id, anchor);
			}
			for (const element of elements) this.contentEl.insertBefore(element, anchor);
		}
	}

	private controlFor(requirement: FieldRequirement): FieldControl {
		let control = this.fieldControls.get(requirement);
		if (!control) {
			control = { requirement, elements: [], value: "", dateParseError: false, suggesters: [], dispose: [] };
			this.fieldControls.set(requirement, control);
		}
		return control;
	}

	private publishControl(control: FieldControl): void {
		const req = control.requirement;
		if (this.settled || !this.requirements.includes(req)) return;
		this.result.set(req.id, control.value);
		if (control.multiSelections) this.multiSelections.set(req.id, control.multiSelections);
		else this.multiSelections.delete(req.id);
		if (control.fileSelections) this.fileSelections.set(req.id, control.fileSelections);
		else this.fileSelections.delete(req.id);
		if (control.dateParseError) this.dateParseErrors.add(req.id);
		else this.dateParseErrors.delete(req.id);
	}

	/** The fields the form answers, as the current answers make them. */
	public get activeRequirements(): readonly FieldRequirement[] {
		return this.requirements
			.filter((req) => this.isFieldVisible(req.id))
			.flatMap((req) => this.dependents.current(req) ?? []);
	}

	public readonly picksOf = (id: string): string[] | undefined => this.fileSelections.get(id) ?? this.multiSelections.get(id);

	private answersChanged(): void {
		this.updatePreviewDebounced();
		this.dependents.refresh();
	}

	/** Shows what a field that depends on other answers offers now, in place. */
	private showOffer(req: FieldRequirement): void {
		const control = this.controlFor(req);
		const field = this.dependents.current(req);
		// A FIELD that has a name keeps it for every answer, so what it reads from tells its offers apart.
		const offers = field ? `${field.answerKey} ${field.fieldSpecifier ?? ""}` : "";
		if (!field || control.offers !== offers) {
			control.offer?.(field ? { field } : { waitsFor: this.dependents.waitsFor(req)?.label });
			control.offers = offers;
		}
		for (const element of control.elements) {
			element.querySelector(".setting-item-name")?.replaceChildren(this.decorateLabel(field ?? req));
		}
		// It can now ask for the same as another field, or no longer.
		this.hideFields();
	}

	private hideFields(): void {
		for (const [id, elements] of this.fieldElements) {
			for (const element of elements) element.hidden = !this.isFieldVisible(id);
		}
	}

	private isFieldVisible(id: string): boolean {
		const field = this.requirements.find((req) => req.id === id);
		// What a repeat asks for is answered too, by the earlier field.
		return field !== undefined && this.isAsked(id) && !this.dependents.isRepeat(field) && canResolve(field, (needed) => this.isAsked(needed));
	}

	/** Whether the form asks for `id` with the notes picked so far, as far as that is up to the field itself. */
	private isAsked(id: string): boolean {
		const field = this.requirements.find((req) => req.id === id);
		if (!field || field.runtimeOnly) return false;
		const conditions = this.discoveryForm?.visibleForNotes.get(id);
		return !conditions || conditions.some((condition) => acceptsDiscoverySelection(condition, this.discoverySelections));
	}

	private updateFieldVisibility(updatePreview = true): void {
		this.updateFieldMetadata();
		this.hideFields();
		for (const control of this.fieldControls.values()) {
			if (this.requirements.includes(control.requirement) && this.isFieldVisible(control.requirement.id)) continue;
			for (const suggester of control.suggesters) suggester.close();
		}
		for (const [requirement, input] of this.imagePasteInputs) {
			this.syncImagePaste(requirement, input);
		}
		if (updatePreview) this.answersChanged();
	}

	/** Gives each field what the steps that ask for it say about it, given the notes picked so far. */
	private updateFieldMetadata(): void {
		for (const [index, req] of this.requirements.entries()) {
			const usages = this.discoveryForm?.fieldUsages.get(req.id);
			const resolved = usages && resolveDiscoveryFieldRequirement(usages, this.discoverySelections);
			if (!resolved) continue;
			const next = { ...resolved, id: req.id, group: req.group };
			if (!this.fieldElements.has(req.id)) {
				this.requirements[index] = next;
				continue;
			}
			const shown = controlDefinition(req) === controlDefinition(next) ? req : this.swapControl(index, next);
			Object.assign(shown, { optional: next.optional, pathContext: next.pathContext, runtimeOnly: next.runtimeOnly });
			for (const element of this.fieldElements.get(shown.id) ?? []) {
				element.querySelector(".setting-item-name")?.replaceChildren(this.decorateLabel(shown));
				const select = shown.type === "dropdown" && !shown.options?.includes("") ? element.querySelector("select") : null;
				if (select) this.syncSkipOption(shown, select);
			}
		}
	}

	/** Shows `next`'s control in place of the current one, whose draft is kept for when it comes back. */
	private swapControl(index: number, next: FieldRequirement): FieldRequirement {
		const previous = this.controlFor(this.requirements[index]);
		previous.value = this.result.get(next.id) ?? previous.value;
		for (const suggester of previous.suggesters) suggester.close();
		for (const element of previous.elements) {
			element.hidden = true;
			element.remove();
		}
		const cached = Array.from(this.fieldControls.values()).find((control) =>
			control.requirement.id === next.id && controlDefinition(control.requirement) === controlDefinition(next));
		const shown = cached?.requirement ?? next;
		this.requirements[index] = shown;
		if (cached) {
			for (const element of cached.elements) {
				this.contentEl.insertBefore(element, this.fieldAnchors.get(shown.id) ?? null);
			}
			this.fieldElements.set(shown.id, cached.elements);
			this.publishControl(cached);
		} else {
			this.renderField(shown);
		}
		return shown;
	}

	/** An optional dropdown offers leaving it empty. */
	private syncSkipOption(req: FieldRequirement, select: HTMLSelectElement): void {
		const skip = Array.from(select.options).find((option) => option.value === "");
		if (req.optional && !skip) {
			select.createEl("option", { value: "", text: SKIP_EMPTY_LABEL, prepend: true });
		} else if (!req.optional && skip) {
			skip.remove();
			const control = this.controlFor(req);
			control.value = select.value;
			this.publishControl(control);
		}
	}

	private renderNoteField(note: DiscoveryNoteField): void {
		const setting = new Setting(this.contentEl).setName("Note");
		setting.settingEl.addClass("qa-onepage-file-picker-setting");
		const container = setting.controlEl.createDiv({ cls: "qa-onepage-file-picker" });
		const selected = container.createDiv({ cls: "qa-onepage-file-picker__selection" });
		selected.setAttribute("aria-live", "polite");
		const input = new TextComponent(container).setPlaceholder("Search notes or create new note");
		input.inputEl.addClass("qa-onepage-file-picker__input");
		input.inputEl.setAttribute("aria-label", `Note for ${note.choice.name}`);
		let suggester: NoteDiscoveryInputSuggest | undefined;
		const showSelection = (selection: TemplateNoteSelection) => {
			suggester?.close();
			this.discoverySelections.set(note.id, selection);
			selected.empty();
			const action = existingNoteActionVerb(note.choice.existingNoteAction);
			const label = selection.kind === "existing"
				? `${action === "Open" ? "" : `${action}: `}${selection.path.replace(/\.md$/i, "")}`
				: `Create: ${selection.title}`;
			const chip = selected.createDiv({ cls: "qa-onepage-file-picker__chip" });
			chip.createSpan({ cls: "qa-onepage-file-picker__chip-label", text: label });
			const change = chip.createEl("button", { cls: "qa-onepage-file-picker__remove", text: "×" });
			change.type = "button";
			change.setAttribute("aria-label", "Change note");
			change.addEventListener("click", () => {
				this.discoverySelections.delete(note.id);
				selected.empty();
				input.inputEl.hidden = false;
				this.updateFieldVisibility();
				input.inputEl.focus();
			});
			input.inputEl.hidden = true;
			this.updateFieldVisibility();
			change.focus();
		};
		try {
			suggester = new NoteDiscoveryInputSuggest(this.app, input.inputEl, note.choice, showSelection, this.scope);
			this.discoverySuggesters.push(suggester);
		} catch {
			new Notice("Note search is unavailable. Type a new note title.");
		}
		this.discoveryInputs.set(note.id, {
			input: input.inputEl,
			select: showSelection,
			resolve: () => suggester
				? suggester.resolveInput(input.inputEl.value)
				: createTemplateNoteSelection(input.inputEl.value),
		});
	}

	private renderFieldControl(req: FieldRequirement): void {
		new OnePageFieldRenderer(this.app, this.contentEl, {
			controlFor: (requirement) => this.controlFor(requirement),
			initialValue: (id) => this.initialValues.get(id),
			publish: (control) => this.publishControl(control),
			answersChanged: () => this.answersChanged(),
			decorateLabel: (requirement) => this.decorateLabel(requirement),
			attachFreeText: (requirement, input, container) => {
				this.enableImagePaste(requirement, input);
				this.attachFreeTextBehaviors(requirement, input, container);
			},
		}).render(req);
	}

	private attachFreeTextBehaviors(
		req: FieldRequirement,
		el: HTMLInputElement | HTMLTextAreaElement,
		container: HTMLElement,
	): void {
		const control = this.controlFor(req);
		const field: OnePageFreeTextField = { id: req.id, el };
		this.freeTextFields.push(field);
		const suggester = attachPromptSuggester(this.app, el, req, () =>
			(this.freeTextSuggestions ??= vaultSuggestions(this.app)), this.scope);
		if (suggester) control.suggesters.push(suggester);
		if (req.preview) {
			// Its height moves the list, which belongs next to the field and its preview.
			const preview = new PromptPreview(container, el, req.preview, () => suggester?.reposition());
			field.preview = preview;
			el.addEventListener("input", () => preview.update());
			control.dispose.push(() => preview.destroy());
		}
		el.addEventListener("focus", () => {
			this.lastFocusedFreeText = field;
		});
	}

	private insertTarget(): OnePageFreeTextField | undefined {
		if (this.lastFocusedFreeText && this.contentEl.contains(this.lastFocusedFreeText.el) && this.isFieldVisible(this.lastFocusedFreeText.id)) return this.lastFocusedFreeText;
		return this.freeTextFields.find((field) => this.contentEl.contains(field.el) && this.isFieldVisible(field.id));
	}

	/**
	 * Free-text fields accept clipboard-image paste unless any occurrence of the
	 * variable was path context, where an embed link would corrupt the path. The
	 * destination is unresolved at preflight, so the saver runs with "".
	 */
	private enableImagePaste(
		req: FieldRequirement,
		inputEl: HTMLInputElement | HTMLTextAreaElement,
	): void {
		this.imagePasteInputs.set(req, inputEl);
		this.syncImagePaste(req, inputEl);
	}

	private syncImagePaste(
		req: FieldRequirement,
		inputEl: HTMLInputElement | HTMLTextAreaElement,
	): void {
		const handle = this.imagePasteHandles.get(req);
		if (this.settled || req.pathContext || !this.requirements.includes(req) || !this.isFieldVisible(req.id)) {
			if (!this.settled && !req.pathContext && handle?.isBusy()) {
				void handle.whenIdle().then(() => this.syncImagePaste(req, inputEl));
				return;
			}
			handle?.detach();
			this.imagePasteHandles.delete(req);
		} else if (!handle) {
			this.imagePasteHandles.set(req, attachImagePasteHandler(this.app, inputEl, {}));
		}
	}

	private decorateLabel(req: FieldRequirement): string | DocumentFragment {
		if (!req.optional) return req.label;

		// Use the modal's own document (popout-aware) rather than the bare global.
		const doc = this.contentEl.ownerDocument;
		const fragment = doc.win.createFragment();
		fragment.appendChild(doc.createTextNode(req.label));
		fragment.createSpan({ text: " (optional)", cls: "qa-onepage-optional-badge" });
		return fragment;
	}

	private submit() {
		if (this.settled) return;
		const previouslyHidden = new Set(this.requirements
			.filter((req) => !this.isFieldVisible(req.id)).map((req) => req.id));
		for (const note of this.discoveryForm?.notes ?? []) {
			if (this.discoverySelections.has(note.id)) continue;
			const field = this.discoveryInputs.get(note.id);
			if (!field) continue;
			if (!field.input.value.trim()) {
				new Notice("Enter a note title or choose an existing note.");
				field.input.focus();
				return;
			}
			try {
				field.select(field.resolve());
			} catch (error) {
				new Notice(error instanceof Error ? error.message : "Could not select this note.");
				field.input.focus();
				return;
			}
		}
		const activeControls = Array.from(this.fieldControls.values()).filter((control) =>
			this.requirements.includes(control.requirement) && this.isFieldVisible(control.requirement.id));
		for (const control of activeControls) control.commitDraft?.();
		// A required single-file picker starts empty, so Submit waits for a pick.
		// Multi-file pickers may stay empty, as the run's multi-select allows.
		// One that waits for another answer is left to the run, which then asks for it.
		const needsPick = (req: FieldRequirement) =>
			(req.picksLink || (req.type === "file-picker" && !req.optional && !req.suggesterConfig?.multiSelect)) && this.dependents.current(req) !== undefined;
		const revealed = this.requirements.find((req) => previouslyHidden.has(req.id) && this.isFieldVisible(req.id) &&
			!req.optional && !needsPick(req) && !(this.result.get(req.id) ?? this.initialValues.get(req.id) ?? req.defaultValue));
		if (revealed) {
			this.focusField(revealed.id);
			return;
		}
		// The answers a field depends on may have changed a moment ago. It must not submit what it offered for the earlier ones.
		if (this.dependents.settling) {
			void this.dependents.settling.then(() => this.submit());
			return;
		}
		const unpicked = this.requirements.find((req) =>
			this.isFieldVisible(req.id) && needsPick(req) && !this.result.get(req.id));
		if (unpicked) {
			new Notice(`QuickAdd: Choose a ${unpicked.picksLink ? "note" : "file"} for "${unpicked.label}".`);
			this.focusField(unpicked.id);
			return;
		}
		for (const control of activeControls) {
			const problem = control.validate?.();
			if (!problem) continue;
			new Notice(problem);
			this.focusField(control.requirement.id);
			return;
		}
		// A pasted image may still be saving in one of the fields; defer so
		// paste-then-Mod+Enter submits WITH the embed link.
		const busyHandle = Array.from(this.imagePasteHandles.values()).find((handle) =>
			handle.isBusy(),
		);
		if (busyHandle) {
			void busyHandle.whenIdle().then(() => this.submit());
			return;
		}
		const out: Record<string, string> = {};

		// A required date whose typed text failed to parse must not slip through:
		// without a parse error the value would be silently dropped (and the
		// script path has no sequential re-prompt to recover it). Block Submit and
		// point the user at the offending field instead.
		const erroredDate = this.requirements.find(
			(req) =>
				this.isFieldVisible(req.id) &&
				req.type === "date" &&
				!req.optional &&
				this.dateParseErrors.has(req.id),
		);
		if (erroredDate) {
			new Notice(
				`QuickAdd: "${erroredDate.label}" is not a valid date. Fix it or clear it before submitting.`,
			);
			this.focusField(erroredDate.id);
			return;
		}

		Object.assign(out, this.collectAnswers());
		this.settled = true;
		this.close();
		this.resolvePromise(out);
	}

	/**
	 * Take the user to a field Submit refused. On a phone, focus would raise the
	 * keyboard, and a note picker's list would then cover the notice and the
	 * field's name, so the field is only scrolled into view, as Obsidian does
	 * not focus a phone dialog's fields itself.
	 */
	private focusField(id: string): void {
		const field = this.fieldElements.get(id)?.[0];
		if (Platform.isPhone) field?.scrollIntoView({ block: "nearest" });
		else field?.querySelector<HTMLElement>("input, textarea, select")?.focus();
	}

	/**
	 * The answers as the consumer will receive them, shared with the live preview
	 * so it never renders a withheld value. A required blank date, or one whose
	 * text failed to parse, is omitted so the sequential date prompt still fires.
	 */
	private collectAnswers(): Record<string, string> {
		const requirementsById = new Map(
			this.requirements.map((req) => [req.id, req] as const),
		);
		const out: Record<string, string> = {};
		this.result.forEach((v, k) => {
			if (!this.isFieldVisible(k)) return;
			const requirement = requirementsById.get(k);
			if (requirement && !this.dependents.current(requirement)) return;
			if (requirement?.type === "date" && v === "") {
				const hasParseError = this.dateParseErrors.has(k);
				if (!requirement.optional || hasParseError) return;
			}

			// Stored verbatim: the formatter substitutes {{VALUE}} as-is, so
			// escaping here would corrupt paths and code.
			out[k] = v;
		});
		return out;
	}

	private collectPreviewAnswers(): Record<string, unknown> {
		const answers = this.collectAnswers();
		return Object.fromEntries(this.activeRequirements.flatMap(({ id, answerKey, suggesterConfig }) => {
			const answer = (suggesterConfig?.multiSelect ? this.picksOf(id) : undefined) ?? answers[id];
			return answer === undefined ? [] : [[answerKey ?? id, answer]];
		}));
	}

	private cancel() {
		this.settled = true;
		this.close();
		this.rejectPromise(promptCancelled());
	}

	onClose() {
		this.peek.onHostClosed();
		for (const handle of this.imagePasteHandles.values()) handle.detach();
		this.imagePasteHandles.clear();
		this.imagePasteInputs.clear();
		for (const control of this.fieldControls.values()) {
			for (const suggester of control.suggesters) suggester.destroy();
			for (const dispose of control.dispose) dispose();
		}
		this.freeTextFields.length = 0;
		this.lastFocusedFreeText = undefined;
		for (const suggester of this.discoverySuggesters) suggester.destroy();
		this.discoverySuggesters.length = 0;
		// Esc (or any close that isn't submit/cancel) must settle the promise,
		// otherwise the choice execution hangs forever on waitForClose.
		if (!this.settled) {
			this.settled = true;
			this.rejectPromise(promptCancelled());
		}
	}

	private async updatePreviews() {
		if (!this.computePreview || !this.previewContainerEl) return;
		// Debouncing orders starts, not completions. Commit only the latest pass.
		const token = ++this.previewToken;
		try {
			// The same answers submit() hands over, so an untouched required
			// {{VDATE:}} previews its example date rather than an empty one.
			const rows = await this.computePreview(this.collectPreviewAnswers());
			if (token !== this.previewToken || !this.previewContainerEl) return;

			renderOnePagePreview(this.previewContainerEl, rows);
		} catch {
			// Ignore preview errors
		}
	}
}
