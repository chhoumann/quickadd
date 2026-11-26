<script lang="ts">
import { Menu } from "obsidian";
import { untrack } from "svelte";
import Dropdown from "../../components/Dropdown.svelte";
import IconButton from "../../components/IconButton.svelte";
import ObsidianIcon from "../../components/ObsidianIcon.svelte";
import type {
	ChoiceInputDefinition,
	NoteFilterSpec,
	NoteInputDefinition,
	PropertyFilterOperator,
} from "../../../typedInputs/types";
import {
	PROPERTY_OPERATOR_OPTIONS,
	availableVariableReferences,
	operatorTakesValue,
	parseListField,
	resolveVariableChip,
	type CompactMatchLabels,
} from "./inputsSectionModel";

/** Compact filters for a Note input: only active filter rows plus a visual variable picker. */
let {
	input = $bindable(),
	allInputs,
	match = null,
}: {
	input: NoteInputDefinition;
	allInputs: readonly ChoiceInputDefinition[];
	match?: CompactMatchLabels | null;
} = $props();

const uid = $props.id();
// Keep typed text so a trailing comma survives while typing.
let foldersText = $state(untrack(() => (input.filters?.folders ?? []).join(", ")));
let tagsText = $state(untrack(() => (input.filters?.tags ?? []).join(", ")));
let showFolders = $state(untrack(() => (input.filters?.folders?.length ?? 0) > 0));
let showTags = $state(untrack(() => (input.filters?.tags?.length ?? 0) > 0));

const properties = $derived(input.filters?.properties ?? []);
const varRefs = $derived(availableVariableReferences(allInputs, input.id));
const folderVarRefs = $derived(availableVariableReferences(allInputs, input.id, { foldersOnly: true }));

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

function removeFolders() {
	foldersText = "";
	showFolders = false;
	setFilters({ folders: undefined });
}

function removeTags() {
	tagsText = "";
	showTags = false;
	setFilters({ tags: undefined });
}

function openPropertyVarMenu(event: MouseEvent, clauseIndex: number) {
	const menu = new Menu();
	for (const ref of varRefs) {
		menu.addItem((item) =>
			item
				.setTitle(ref.label)
				.setIcon(ref.kind === "folder" ? "folder" : "link-2")
				.onClick(() => {
					properties[clauseIndex].value = ref.token;
				}),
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

function openFolderVarMenu(event: MouseEvent) {
	const menu = new Menu();
	for (const ref of folderVarRefs) {
		menu.addItem((item) =>
			item
				.setTitle(ref.label)
				.setIcon("folder")
				.onClick(() => {
					const current = foldersText.trim();
					foldersText = current ? `${current}, ${ref.token}` : ref.token;
					setFilters({ folders: parseListField(foldersText) });
				}),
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

<div class="qa-input-filters">
	<div class="qa-input-filters-header">
		<span class="qa-input-filters-title">Filters</span>
		{#if match}
			<span
				class="qa-input-match-count"
				class:is-empty={match.kind === "empty"}
				class:is-dynamic={match.kind === "dynamic"}
				title={match.sample ? `With ${match.sample}` : undefined}
			>
				{match.expanded}
			</span>
		{/if}
	</div>

	{#if showFolders || showTags || properties.length > 0}
		<div class="qa-input-filter-rows">
			{#if showFolders}
				<div class="qa-input-filter-row">
					<label class="qa-input-filter-kind" for="{uid}-folders">Folder</label>
					<div class="qa-input-value-slot">
						<input
							id="{uid}-folders"
							type="text"
							spellcheck="false"
							bind:value={foldersText}
							placeholder="e.g. Writing/Fiction"
							aria-label="Folders"
							oninput={(e) => setFilters({ folders: parseListField(e.currentTarget.value) })}
						/>
						{#if folderVarRefs.length > 0}
							<button
								type="button"
								class="qa-input-var-trigger"
								aria-label="Insert input folder"
								title="Use another input's folder"
								onclick={openFolderVarMenu}
							>
								<ObsidianIcon iconId="braces" size={13} />
							</button>
						{/if}
					</div>
					<IconButton iconId="x" label="Remove folder filter" onclick={removeFolders} />
				</div>
			{/if}

			{#if showTags}
				<div class="qa-input-filter-row">
					<label class="qa-input-filter-kind" for="{uid}-tags">Tag</label>
					<div class="qa-input-value-slot">
						<input
							id="{uid}-tags"
							type="text"
							spellcheck="false"
							bind:value={tagsText}
							placeholder="e.g. character, active"
							aria-label="Tags"
							oninput={(e) => setFilters({ tags: parseListField(e.currentTarget.value) })}
						/>
					</div>
					<IconButton iconId="x" label="Remove tag filter" onclick={removeTags} />
				</div>
			{/if}

			{#each properties as clause, index (index)}
				{@const chip = resolveVariableChip(clause.value, allInputs, input.id)}
				<div class="qa-input-prop-filter-row">
					<input
						class="qa-input-prop-name"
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
						<div class="qa-input-value-slot">
							{#if chip}
								<div class="qa-input-var-pill-box">
									<button
										type="button"
										class="qa-input-var-pill"
										title={`Linked to ${chip.label} (${clause.value}) — click to change`}
										onclick={(e) => openPropertyVarMenu(e, index)}
									>
										<ObsidianIcon iconId="link-2" size={12} />
										<span>{chip.label}</span>
									</button>
									<button
										type="button"
										class="qa-input-var-pill-clear"
										aria-label={`Clear ${chip.label} variable`}
										onclick={() => (clause.value = "")}
									>
										×
									</button>
								</div>
							{:else}
								<input
									class="qa-input-prop-value"
									type="text"
									spellcheck="false"
									value={clause.value ?? ""}
									placeholder="Value"
									aria-label="Property value"
									oninput={(e) => (clause.value = e.currentTarget.value)}
								/>
								{#if varRefs.length > 0}
									<button
										type="button"
										class="qa-input-var-trigger"
										aria-label="Pick input variable"
										title="Match another input"
										onclick={(e) => openPropertyVarMenu(e, index)}
									>
										<ObsidianIcon iconId="link-2" size={13} />
									</button>
								{/if}
							{/if}
						</div>
					{/if}
					<IconButton iconId="x" label="Remove property filter" onclick={() => removeProperty(index)} />
				</div>
			{/each}
		</div>
	{/if}

	<div class="qa-input-filter-actions">
		<button type="button" class="qa-input-add-filter" onclick={addProperty}>
			<ObsidianIcon iconId="plus" size={12} />
			<span>Property</span>
		</button>
		{#if !showFolders}
			<button type="button" class="qa-input-add-filter" onclick={() => (showFolders = true)}>
				<ObsidianIcon iconId="plus" size={12} />
				<span>Folder</span>
			</button>
		{/if}
		{#if !showTags}
			<button type="button" class="qa-input-add-filter" onclick={() => (showTags = true)}>
				<ObsidianIcon iconId="plus" size={12} />
				<span>Tag</span>
			</button>
		{/if}
	</div>
</div>
