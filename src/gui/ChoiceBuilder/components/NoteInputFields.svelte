<script lang="ts">
import { untrack } from "svelte";
import Dropdown from "../../components/Dropdown.svelte";
import IconButton from "../../components/IconButton.svelte";
import type {
	NoteFilterSpec,
	NoteInputDefinition,
	PropertyFilterOperator,
} from "../../../typedInputs/types";
import {
	PROPERTY_OPERATOR_OPTIONS,
	operatorTakesValue,
	parseListField,
} from "./inputsSectionModel";

/** Which notes a Note input offers: rows of the card's field grid. */
let { input = $bindable() }: { input: NoteInputDefinition } = $props();

const uid = $props.id();
// The typed text, so a trailing comma survives until the next entry is typed.
let foldersText = $state(untrack(() => (input.filters?.folders ?? []).join(", ")));
let tagsText = $state(untrack(() => (input.filters?.tags ?? []).join(", ")));
const properties = $derived(input.filters?.properties ?? []);

function setFilters(patch: Partial<NoteFilterSpec>) {
	input.filters = { ...input.filters, ...patch };
}

function addProperty() {
	setFilters({ properties: [...properties, { property: "", operator: "equals", value: "" }] });
}

function removeProperty(index: number) {
	const next = properties.filter((_, i) => i !== index);
	setFilters({ properties: next.length > 0 ? next : undefined });
}

function setOperator(index: number, operator: PropertyFilterOperator) {
	const clause = properties[index];
	clause.operator = operator;
	// A hidden value would still count as a reference to another input.
	if (!operatorTakesValue(operator)) clause.value = undefined;
}

// Open on mount when it holds settings, so they are not hidden; the user owns it after.
function initiallyOpen(node: HTMLDetailsElement, open: boolean) {
	node.open = open;
}
</script>

<div class="qa-input-subheading">Filters</div>

<label class="qa-input-field-label" for="{uid}-folders">Folders</label>
<input
	id="{uid}-folders"
	type="text"
	spellcheck="false"
	bind:value={foldersText}
	placeholder={"e.g. Writing/Fiction or {{work.folder}}/Characters"}
	oninput={(e) => setFilters({ folders: parseListField(e.currentTarget.value) })}
/>

<label class="qa-input-field-label" for="{uid}-tags">Tags</label>
<input
	id="{uid}-tags"
	type="text"
	spellcheck="false"
	bind:value={tagsText}
	placeholder="e.g. character, active"
	oninput={(e) => setFilters({ tags: parseListField(e.currentTarget.value) })}
/>

<span class="qa-input-field-label qa-input-field-label--top">Properties</span>
<div class="qa-input-prop-filters">
	{#each properties as clause, index (index)}
		<div class="qa-input-prop-filter-row">
			<input
				type="text"
				spellcheck="false"
				value={clause.property}
				placeholder="Property"
				aria-label="Property name"
				oninput={(e) => (clause.property = e.currentTarget.value)}
			/>
			<Dropdown
				value={clause.operator}
				options={PROPERTY_OPERATOR_OPTIONS}
				ariaLabel="Operator"
				onchange={(operator) => setOperator(index, operator as PropertyFilterOperator)}
			/>
			{#if operatorTakesValue(clause.operator)}
				<input
					class="qa-input-prop-value"
					type="text"
					spellcheck="false"
					value={clause.value ?? ""}
					placeholder={"e.g. {{work}}"}
					aria-label="Property value"
					oninput={(e) => (clause.value = e.currentTarget.value)}
				/>
			{/if}
			<IconButton iconId="x" label="Remove property filter" onclick={() => removeProperty(index)} />
		</div>
	{/each}
	<button type="button" class="qa-input-add-filter" onclick={addProperty}>Add property filter</button>
</div>

<details
	class="qa-input-advanced"
	use:initiallyOpen={Boolean(input.suggestFromProperty || input.filters?.basePath)}
>
	<summary>Advanced</summary>
	<div class="qa-input-fields">
		<label class="qa-input-field-label" for="{uid}-suggest">Suggest from property</label>
		<input
			id="{uid}-suggest"
			type="text"
			spellcheck="false"
			value={input.suggestFromProperty ?? ""}
			placeholder="e.g. work - lists notes linked there first"
			oninput={(e) => (input.suggestFromProperty = e.currentTarget.value || undefined)}
		/>
		<label class="qa-input-field-label" for="{uid}-base">Base file</label>
		<input
			id="{uid}-base"
			type="text"
			spellcheck="false"
			value={input.filters?.basePath ?? ""}
			placeholder="e.g. Views/Characters.base"
			oninput={(e) => setFilters({ basePath: e.currentTarget.value || undefined })}
		/>
	</div>
</details>
