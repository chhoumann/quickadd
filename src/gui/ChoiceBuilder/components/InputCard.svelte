<script lang="ts">
import { Notice } from "obsidian";
import type { App } from "obsidian";
import { untrack } from "svelte";
import Dropdown from "../../components/Dropdown.svelte";
import IconButton from "../../components/IconButton.svelte";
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
	convertInputType,
	defaultConfigFor,
	defaultKindOptionsFor,
	noteMatchFeedback,
	parseListField,
	parseNumberField,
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
	isFirst,
	isLast,
	onToggle,
	onMove,
	onRemove,
}: {
	input: ChoiceInputDefinition;
	allInputs: readonly ChoiceInputDefinition[];
	app: App;
	baseContents: ReadonlyMap<string, string>;
	expanded: boolean;
	isFirst: boolean;
	isLast: boolean;
	onToggle: () => void;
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

const displayName = $derived(input.name || "input");
const nameError = $derived(validateInputName(input.name, input.id, allInputs));
const hints = $derived(variableHintsForInput(input));
const match = $derived(input.type === "note" ? noteMatchFeedback(app, input, allInputs, baseContents) : null);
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

// The typed text, so a trailing comma survives until the next option is typed.
let optionsText = $state(untrack(() => (input.type === "option" ? (input.options ?? []).join(", ") : "")));

function changeType(type: ChoiceInputType) {
	input = convertInputType(input, type);
	optionsText = "";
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
</script>

{#snippet toggleRow(label: string, checked: boolean, onchange: (on: boolean) => void)}
	<div class="qa-input-toggle-row">
		<span class="qa-input-field-label">{label}</span>
		<div><Toggle {checked} ariaLabel={label} {onchange} /></div>
	</div>
{/snippet}

{#snippet textFields(def: TextInputDefinition)}
	{@render toggleRow("Multiline", def.multiline ?? false, (on) => (def.multiline = on || undefined))}
{/snippet}

{#snippet optionFields(def: OptionInputDefinition)}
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
	{@render toggleRow("Multi-select", def.multi ?? false, (on) => (def.multi = on || undefined))}
	{@render toggleRow("Allow custom", def.allowCustom ?? false, (on) => (def.allowCustom = on || undefined))}
{/snippet}

{#snippet noteToggles(def: NoteInputDefinition)}
	{@render toggleRow("Multi-select", def.multi ?? false, (on) => (def.multi = on || undefined))}
	{@render toggleRow("Allow custom", def.allowCustom ?? false, (on) => (def.allowCustom = on || undefined))}
{/snippet}

{#snippet dateFields(def: DateInputDefinition)}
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
{/snippet}

{#snippet numberFields(def: NumberInputDefinition)}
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
{/snippet}

<div class="qa-input-card" class:is-expanded={expanded}>
	<div class="qa-input-card-header">
		<IconButton
			iconId={expanded ? "chevron-down" : "chevron-right"}
			label={expanded ? `Collapse ${displayName}` : `Expand ${displayName}`}
			ariaExpanded={expanded}
			onclick={onToggle}
		/>
		<input
			class="qa-input-name"
			type="text"
			spellcheck="false"
			value={input.name}
			placeholder="input_name"
			aria-label="Input name"
			aria-invalid={nameError !== null}
			aria-describedby={nameError ? `${uid}-name-error` : undefined}
			oninput={(e) => (input.name = e.currentTarget.value)}
		/>
		<Dropdown
			value={input.type}
			options={INPUT_TYPE_OPTIONS}
			ariaLabel="Input type"
			onchange={(type) => changeType(type as ChoiceInputType)}
		/>
		<span class="qa-input-badges">
			{#if match}
				<span
					class="qa-input-match-badge"
					class:is-empty={match.kind === "empty"}
					class:is-dynamic={match.kind === "dynamic"}
					title={match.sample ? `With ${match.sample}` : undefined}>{match.label}</span
				>
			{/if}
			{#if !expanded && isMulti}<span class="qa-input-flag">multi</span>{/if}
			{#if !expanded && input.required === false}<span class="qa-input-flag">optional</span>{/if}
		</span>
		<span class="qa-input-card-actions">
			<IconButton iconId="arrow-up" label={`Move ${displayName} up`} disabled={isFirst} onclick={() => onMove(-1)} />
			<IconButton iconId="arrow-down" label={`Move ${displayName} down`} disabled={isLast} onclick={() => onMove(1)} />
			<IconButton iconId="trash-2" label={`Delete ${displayName}`} onclick={onRemove} />
		</span>
	</div>

	{#if nameError}
		<div class="qa-input-name-error" id="{uid}-name-error">{nameError}</div>
	{/if}

	{#if expanded}
		<div class="qa-input-card-body">
			{#if hints.length > 0}
				<div class="qa-input-var-hints">
					{#each hints as token (token)}
						<button type="button" class="qa-input-var-chip" title={`Copy ${token}`} onclick={() => copyToken(token)}
							>{token}</button
						>
					{/each}
				</div>
			{/if}

			<div class="qa-input-fields">
				<label class="qa-input-field-label" for="{uid}-label">Label</label>
				<input
					id="{uid}-label"
					type="text"
					value={input.label ?? ""}
					placeholder={input.name}
					oninput={(e) => (input.label = e.currentTarget.value || undefined)}
				/>

				{@render toggleRow("Required", input.required !== false, (on) => (input.required = on ? undefined : false))}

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

				{#if input.type === "text"}
					{@render textFields(input)}
				{:else if input.type === "option"}
					{@render optionFields(input)}
				{:else if input.type === "note"}
					{@render noteToggles(input)}
					<NoteInputFields bind:input />
				{:else if input.type === "date"}
					{@render dateFields(input)}
				{:else if input.type === "number"}
					{@render numberFields(input)}
				{/if}
			</div>
		</div>
	{/if}
</div>
