<script lang="ts">
import { Menu } from "obsidian";
import type { App } from "obsidian";
import SettingGroup from "../../components/SettingGroup.svelte";
import SettingItem from "../../components/SettingItem.svelte";
import ObsidianIcon from "../../components/ObsidianIcon.svelte";
import { analyzeInputDependencies } from "../../../typedInputs/dependencyGraph";
import { findBaseFile } from "../../../typedInputs/noteQuery";
import {
	createDefaultInputDefinition,
	type ChoiceInputDefinition,
	type ChoiceInputType,
} from "../../../typedInputs/types";
import InputCard from "./InputCard.svelte";
import { INPUT_TYPE_OPTIONS, describeCycle, variableHintsForInput } from "./inputsSectionModel";

/**
 * The choice's declared inputs. A choice without any keeps `inputs` undefined,
 * so its saved settings are unchanged by this section.
 */
let { inputs = $bindable(), app }: { inputs: ChoiceInputDefinition[] | undefined; app: App } = $props();

const list = $derived(inputs ?? []);
const cycles = $derived(analyzeInputDependencies(list).cycles);
const summaryTokens = $derived([
	...new Set(list.flatMap(variableHintsForInput).filter((token) => !token.endsWith(".<prop>}}"))),
]);
let expandedId = $state<string | null>(null);

// The `.base` files the Note inputs filter by, read so the match counts apply them as a run does.
const basePathsKey = $derived(
	[...new Set(list.flatMap((def) => (def.type === "note" && def.filters?.basePath) || []))].join("\n"),
);
let baseContents = $state<ReadonlyMap<string, string>>(new Map());
$effect(() => {
	const paths = basePathsKey ? basePathsKey.split("\n") : [];
	let live = true;
	void Promise.all(
		paths.map(async (path) => {
			const file = findBaseFile(app, path);
			return file ? ([[path, await app.vault.cachedRead(file)]] as const) : [];
		}),
	).then((entries) => {
		if (live) baseContents = new Map(entries.flat());
	});
	return () => {
		live = false;
	};
});

function addInput(type: ChoiceInputType) {
	const input = createDefaultInputDefinition(type, list.map((def) => def.name));
	inputs = [...list, input];
	expandedId = input.id;
}

function openAddMenu(event: MouseEvent) {
	const menu = new Menu();
	for (const option of INPUT_TYPE_OPTIONS) {
		menu.addItem((item) => item.setTitle(option.label).setIcon(option.icon).onClick(() => addInput(option.value)));
	}
	const trigger = (event.target as HTMLElement | null)?.closest("button");
	if (!trigger) {
		menu.showAtMouseEvent(event);
		return;
	}
	const rect = trigger.getBoundingClientRect();
	menu.showAtPosition({ x: rect.left, y: rect.bottom + 4, width: rect.width, overlap: true });
}

function move(index: number, delta: -1 | 1) {
	const target = index + delta;
	if (target < 0 || target >= list.length) return;
	const next = [...list];
	[next[index], next[target]] = [next[target], next[index]];
	inputs = next;
}

function remove(index: number) {
	const next = list.filter((_, i) => i !== index);
	inputs = next.length > 0 ? next : undefined;
}
</script>

{#snippet addButton()}
	<button type="button" class="qa-inputs-add" aria-haspopup="menu" onclick={openAddMenu}>
		<ObsidianIcon iconId="plus" size={14} />
		<span>Add input</span>
	</button>
{/snippet}

<SettingGroup heading="Inputs">
	{#if list.length === 0}
		<SettingItem
			name="Typed inputs"
			desc="Ask for notes, options, dates and more, with smart defaults and filters."
			control={addButton}
		/>
	{:else}
		<div class="qa-inputs-list">
			{#each cycles as cycle (cycle.join("\n"))}
				<div class="qa-input-cycle-warning" role="alert">
					Circular reference: {describeCycle(cycle)}. Each input waits for the next, so none of them can be filled.
				</div>
			{/each}
			{#each list as input, index (input.id)}
				<InputCard
					bind:input={list[index]}
					allInputs={list}
					{app}
					{baseContents}
					expanded={expandedId === input.id}
					isFirst={index === 0}
					isLast={index === list.length - 1}
					onToggle={() => (expandedId = expandedId === input.id ? null : input.id)}
					onMove={(delta) => move(index, delta)}
					onRemove={() => remove(index)}
				/>
			{/each}
			<div class="qa-inputs-footer">
				{@render addButton()}
				{#if summaryTokens.length > 0}
					<div class="qa-inputs-summary">
						<span>Use in formats:</span>
						{#each summaryTokens as token (token)}<code>{token}</code>{/each}
					</div>
				{/if}
			</div>
		</div>
	{/if}
</SettingGroup>
