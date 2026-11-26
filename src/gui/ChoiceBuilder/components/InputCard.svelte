<script lang="ts">
import { Menu, Notice } from "obsidian";
import type { App } from "obsidian";
import { untrack } from "svelte";
import Dropdown from "../../components/Dropdown.svelte";
import IconButton from "../../components/IconButton.svelte";
import ObsidianIcon from "../../components/ObsidianIcon.svelte";
import Toggle from "../../components/Toggle.svelte";
import { defaultDateVariableFormat } from "../../../utils/dateTokenCodec";
import type {
	ChoiceInputDefinition,
	ChoiceInputType,
	DateInputDefinition,
	NoteInputDefinition,
	NumberInputDefinition,
	OptionInputDefinition,
	TextInputDefinition,
} from "../../../typedInputs/types";
import NoteInputFields from "./NoteInputFields.svelte";
import {
	INPUT_TYPE_OPTIONS,
	collapsedRowSummary,
	compactMatchLabels,
	convertInputType,
	defaultConfigFor,
	defaultKindOptionsFor,
	inputDisplayName,
	noteMatchFeedback,
	optionsSummary,
	parseListField,
	parseNumberField,
	slugifyInputName,
	validateInputName,
	variableHintsForInput,
	type DefaultKind,
} from "./inputsSectionModel";

let {
	input = $bindable(),
	allInputs,
	app,
	baseContents,
	expanded,
	autoDeriveKey = false,
	isFirst,
	isLast,
	onToggle,
	onCustomKey = () => {},
	onMove,
	onRemove,
}: {
	input: ChoiceInputDefinition;
	allInputs: readonly ChoiceInputDefinition[];
	app: App;
	baseContents: ReadonlyMap<string, string>;
	expanded: boolean;
	autoDeriveKey?: boolean;
	isFirst: boolean;
	isLast: boolean;
	onToggle: () => void;
	onCustomKey?: () => void;
	onMove: (delta: -1 | 1) => void;
	onRemove: () => void;
} = $props();

const uid = $props.id();
const OPTION_SOURCES = [
	{ value: "static", label: "Static list" },
	{ value: "property", label: "Vault property" },
];
const BOOLEAN_VALUES = [
	{ value: "true", label: "On" },
	{ value: "false", label: "Off" },
];

const titleText = $derived(inputDisplayName(input));
const nameError = $derived(validateInputName(input.name, input.id, allInputs));
const hints = $derived(variableHintsForInput(input));
const rawMatch = $derived(input.type === "note" ? noteMatchFeedback(app, input, allInputs, baseContents) : null);
const compactMatch = $derived(rawMatch ? compactMatchLabels(rawMatch) : null);
const rowSummary = $derived(collapsedRowSummary(input, allInputs));
const secondarySummary = $derived(optionsSummary(input));
const supportsMulti = $derived(input.type === "note" || input.type === "option");
const isMulti = $derived((input.type === "note" || input.type === "option") && input.multi === true);
const defaultKind = $derived(input.default?.kind ?? "none");
const defaultText = $derived.by(() => {
	const config = input.default;
	switch (config?.kind) {
		case "static":
			return config.value;
		case "active-property":
			return config.property;
		case "active-note":
			return config.fallbackProperty ?? "";
		default:
			return "";
	}
});

// The natural display name edited in the single Name box.
let nameFieldText = $state(untrack(() => input.label ?? input.name));
// The typed text for static options, so a trailing comma survives while typing.
let optionsText = $state(untrack(() => (input.type === "option" ? (input.options ?? []).join(", ") : "")));

function onDisplayNameInput(value: string) {
	nameFieldText = value;
	const trimmed = value.trim();
	if (autoDeriveKey) {
		input.label = trimmed || undefined;
		input.name = trimmed ? slugifyInputName(trimmed, allInputs, input.id) : "";
	} else {
		input.label = trimmed || undefined;
	}
}

function onCustomKeyInput(value: string) {
	onCustomKey();
	input.name = value;
}

function changeType(type: ChoiceInputType) {
	input = convertInputType(input, type);
	optionsText = "";
}

function setMulti(multi: boolean) {
	if (input.type !== "note" && input.type !== "option") return;
	input.multi = multi || undefined;
}

function setAllowCustom(on: boolean) {
	if (input.type !== "note" && input.type !== "option") return;
	input.allowCustom = on || undefined;
}

function setSuggestFromProperty(def: NoteInputDefinition, value: string) {
	def.suggestFromProperty = value || undefined;
}

function setBasePath(def: NoteInputDefinition, value: string) {
	def.filters = { ...def.filters, basePath: value || undefined };
}

function setDefaultText(text: string) {
	const config = input.default;
	if (config?.kind === "static") config.value = text;
	else if (config?.kind === "active-property") config.property = text;
	else if (config?.kind === "active-note") config.fallbackProperty = text || undefined;
}

async function copyToken(token: string) {
	try {
		await navigator.clipboard.writeText(token);
		new Notice(`Copied ${token}`);
	} catch {
		new Notice(`Could not copy ${token}.`);
	}
}

function onTokenBadgeClick(event: MouseEvent) {
	event.stopPropagation();
	if (hints.length <= 1) {
		if (hints[0]) void copyToken(hints[0]);
		return;
	}
	const menu = new Menu();
	for (const token of hints) {
		const desc = token.endsWith(".folder}}")
			? "Folder path"
			: token.endsWith(".<prop>}}")
				? "Any note property"
				: "Selected note";
		menu.addItem((item) =>
			item
				.setTitle(`${token}  —  ${desc}`)
				.setIcon("copy")
				.onClick(() => void copyToken(token)),
		);
	}
	const trigger = (event.target as HTMLElement | null)?.closest("button");
	if (!trigger) {
		menu.showAtMouseEvent(event);
		return;
	}
	const rect = trigger.getBoundingClientRect();
	menu.showAtPosition({ x: rect.left, y: rect.bottom + 4, width: rect.width, overlap: true });
}
</script>

{#snippet toggleRow(label: string, checked: boolean, onchange: (on: boolean) => void)}
	<div class="qa-input-toggle-row">
		<span class="qa-input-field-label">{label}</span>
		<div><Toggle {checked} ariaLabel={label} {onchange} /></div>
	</div>
{/snippet}

{#snippet textFields(def: TextInputDefinition)}
	<div class="qa-input-fields">
		{@render toggleRow("Multiline", def.multiline ?? false, (on) => (def.multiline = on || undefined))}
	</div>
{/snippet}

{#snippet optionFields(def: OptionInputDefinition)}
	<div class="qa-input-fields">
		<span class="qa-input-field-label">Source</span>
		<div>
			<Dropdown
				value={def.source}
				options={OPTION_SOURCES}
				ariaLabel="Source"
				onchange={(source) => (def.source = source === "property" ? "property" : "static")}
			/>
		</div>
		{#if def.source === "static"}
			<label class="qa-input-field-label" for="{uid}-options">Options</label>
			<input
				id="{uid}-options"
				type="text"
				bind:value={optionsText}
				placeholder="e.g. draft, review, done"
				oninput={(e) => (def.options = parseListField(e.currentTarget.value) ?? [])}
			/>
		{:else}
			<label class="qa-input-field-label" for="{uid}-property">Property</label>
			<input
				id="{uid}-property"
				type="text"
				spellcheck="false"
				value={def.propertyName ?? ""}
				placeholder="e.g. status"
				oninput={(e) => (def.propertyName = e.currentTarget.value || undefined)}
			/>
		{/if}
	</div>
{/snippet}

{#snippet dateFields(def: DateInputDefinition)}
	<div class="qa-input-fields">
		<label class="qa-input-field-label" for="{uid}-format">Format</label>
		<input
			id="{uid}-format"
			type="text"
			spellcheck="false"
			value={def.dateFormat ?? ""}
			placeholder={defaultDateVariableFormat(def.withTime ?? false)}
			oninput={(e) => (def.dateFormat = e.currentTarget.value || undefined)}
		/>
		{@render toggleRow("Include time", def.withTime ?? false, (on) => (def.withTime = on || undefined))}
	</div>
{/snippet}

{#snippet noteAdvancedOptions(def: NoteInputDefinition)}
	<label class="qa-input-field-label" for="{uid}-suggest">Suggest from property</label>
	<input
		id="{uid}-suggest"
		type="text"
		spellcheck="false"
		value={def.suggestFromProperty ?? ""}
		placeholder="e.g. work — lists linked notes first"
		oninput={(e) => setSuggestFromProperty(def, e.currentTarget.value)}
	/>

	<label class="qa-input-field-label" for="{uid}-base">Base file</label>
	<input
		id="{uid}-base"
		type="text"
		spellcheck="false"
		value={def.filters?.basePath ?? ""}
		placeholder="e.g. Views/Characters.base"
		oninput={(e) => setBasePath(def, e.currentTarget.value)}
	/>
{/snippet}

{#snippet numberFields(def: NumberInputDefinition)}
	<div class="qa-input-fields">
		<span class="qa-input-field-label">Range</span>
		<div class="qa-input-inline">
			<input
				type="number"
				value={def.min ?? ""}
				placeholder="Min"
				aria-label="Minimum"
				onchange={(e) => (def.min = parseNumberField(e.currentTarget.value))}
			/>
			<input
				type="number"
				value={def.max ?? ""}
				placeholder="Max"
				aria-label="Maximum"
				onchange={(e) => (def.max = parseNumberField(e.currentTarget.value))}
			/>
			<input
				type="number"
				value={def.step ?? ""}
				placeholder="Step"
				aria-label="Step"
				onchange={(e) => (def.step = parseNumberField(e.currentTarget.value))}
			/>
		</div>
	</div>
{/snippet}

<div class="qa-input-card" class:is-expanded={expanded} data-input-name={input.name}>
	<div class="qa-input-card-header">
		<button
			type="button"
			class="qa-input-row-toggle"
			aria-expanded={expanded}
			aria-label={expanded ? `Collapse ${titleText}` : `Expand ${titleText}`}
			onclick={onToggle}
		>
			<span class="qa-input-row-chevron" aria-hidden="true">
				<ObsidianIcon iconId={expanded ? "chevron-down" : "chevron-right"} size={14} />
			</span>
			<span class="qa-input-row-title">{titleText}</span>
			{#if !expanded}
				<span class="qa-input-row-sep" aria-hidden="true">—</span>
				<span class="qa-input-row-meta" title={rowSummary}>{rowSummary}</span>
				{#if compactMatch}
					<span
						class="qa-input-row-count"
						class:is-empty={compactMatch.kind === "empty"}
						class:is-dynamic={compactMatch.kind === "dynamic"}
						title={compactMatch.sample ? `${compactMatch.expanded} (with ${compactMatch.sample})` : undefined}
					>
						{compactMatch.collapsed}
					</span>
				{/if}
			{/if}
		</button>

		{#if expanded && hints.length > 0}
			<button
				type="button"
				class="qa-input-var-chip"
				title={hints.length > 1 ? `Copy token (${hints.join(", ")})` : `Copy ${hints[0]}`}
				onclick={onTokenBadgeClick}
			>
				{hints[0]}
			</button>
		{/if}

		<span class="qa-input-card-actions">
			<IconButton iconId="arrow-up" label={`Move ${titleText} up`} disabled={isFirst} onclick={() => onMove(-1)} />
			<IconButton iconId="arrow-down" label={`Move ${titleText} down`} disabled={isLast} onclick={() => onMove(1)} />
			<IconButton iconId="x" label={`Delete ${titleText}`} onclick={onRemove} />
		</span>
	</div>

	{#if nameError && !expanded}
		<div class="qa-input-name-error">{nameError}</div>
	{/if}

	{#if expanded}
		<div class="qa-input-card-body">
			<div class="qa-input-top-row">
				<input
					class="qa-input-name"
					type="text"
					value={nameFieldText}
					placeholder="Input name"
					aria-label="Input name"
					oninput={(e) => onDisplayNameInput(e.currentTarget.value)}
				/>
				<Dropdown
					value={input.type}
					options={INPUT_TYPE_OPTIONS}
					ariaLabel="Input type"
					onchange={(type) => changeType(type as ChoiceInputType)}
				/>
				{#if supportsMulti}
					<div class="qa-segmented-control" role="group" aria-label="Selection mode">
						<button
							type="button"
							class="qa-segmented-btn"
							class:is-active={!isMulti}
							aria-pressed={!isMulti}
							onclick={() => setMulti(false)}
						>
							Single
						</button>
						<button
							type="button"
							class="qa-segmented-btn"
							class:is-active={isMulti}
							aria-pressed={isMulti}
							onclick={() => setMulti(true)}
						>
							Multi
						</button>
					</div>
				{/if}
			</div>

			{#if input.type === "note"}
				<NoteInputFields bind:input {allInputs} match={compactMatch} />
			{:else if input.type === "option"}
				{@render optionFields(input)}
			{:else if input.type === "text"}
				{@render textFields(input)}
			{:else if input.type === "date"}
				{@render dateFields(input)}
			{:else if input.type === "number"}
				{@render numberFields(input)}
			{/if}

			<details class="qa-input-options" open={nameError !== null ? true : undefined}>
				<summary class="qa-input-options-summary">
					<span class="qa-input-options-label">Options</span>
					{#if secondarySummary}
						<span class="qa-input-options-meta">{secondarySummary}</span>
					{/if}
				</summary>

				<div class="qa-input-fields qa-input-options-body">
					<span class="qa-input-field-label">Default</span>
					<div class="qa-input-inline">
						<Dropdown
							value={defaultKind}
							options={defaultKindOptionsFor(input.type)}
							ariaLabel="Default"
							onchange={(kind) => (input.default = defaultConfigFor(kind as DefaultKind, input.type))}
						/>
						{#if defaultKind === "static" && input.type === "toggle"}
							<Dropdown
								value={defaultText}
								options={BOOLEAN_VALUES}
								ariaLabel="Default value"
								onchange={setDefaultText}
							/>
						{:else if defaultKind !== "none"}
							<input
								type="text"
								spellcheck="false"
								value={defaultText}
								placeholder={defaultKind === "static"
									? "Value"
									: defaultKind === "active-note"
										? `Fallback property (default: ${input.name})`
										: "Property name"}
								aria-label={defaultKind === "static" ? "Default value" : "Default property"}
								oninput={(e) => setDefaultText(e.currentTarget.value)}
							/>
						{/if}
					</div>

					{@render toggleRow("Required", input.required !== false, (on) => (input.required = on ? undefined : false))}

					{#if input.type === "note" || input.type === "option"}
						{@render toggleRow("Allow custom values", input.allowCustom ?? false, setAllowCustom)}
					{/if}

					{#if input.type === "note"}
						{@render noteAdvancedOptions(input)}
					{/if}

					<label class="qa-input-field-label" for="{uid}-key">Variable key</label>
					<div class="qa-input-key-field">
						<input
							id="{uid}-key"
							class="qa-input-key-input"
							type="text"
							spellcheck="false"
							value={input.name}
							placeholder="input_key"
							aria-label="Variable key"
							aria-invalid={nameError !== null}
							aria-describedby={nameError ? `${uid}-name-error` : undefined}
							oninput={(e) => onCustomKeyInput(e.currentTarget.value)}
						/>
						{#if nameError}
							<div class="qa-input-name-error" id="{uid}-name-error">{nameError}</div>
						{/if}
					</div>
				</div>
			</details>
		</div>
	{/if}
</div>
