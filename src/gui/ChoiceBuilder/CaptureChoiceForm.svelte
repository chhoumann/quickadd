<script lang="ts">
import type { App } from "obsidian";
import type { ChoiceBuilderPlugin } from "../../types/pluginContext";
import type ICaptureChoice from "../../types/choices/ICaptureChoice";
import { validateTemplatePath } from "./validateTemplatePath";
import { FormatSyntaxSuggester } from "../suggesters/formatSyntaxSuggester";
import SettingItem from "../components/SettingItem.svelte";
import SettingGroup from "../components/SettingGroup.svelte";
import Toggle from "../components/Toggle.svelte";
import Dropdown from "../components/Dropdown.svelte";
import ValidatedInput from "./components/ValidatedInput.svelte";
import LabeledField from "./components/LabeledField.svelte";
import FormatPreviewField from "./components/FormatPreviewField.svelte";
import FormatTokenHint from "./components/FormatTokenHint.svelte";
import AppendLinkSetting from "./components/AppendLinkSetting.svelte";
import FileOpeningSetting from "./components/FileOpeningSetting.svelte";
import OnePageOverrideSetting from "./components/OnePageOverrideSetting.svelte";
import DateOriginSetting from "./components/DateOriginSetting.svelte";
import CommandPaletteSetting from "./components/CommandPaletteSetting.svelte";
import CaptureTargetSetting from "./components/CaptureTargetSetting.svelte";
import WritePositionSetting from "./components/WritePositionSetting.svelte";
import ChoiceIconSetting from "./components/ChoiceIconSetting.svelte";

/**
 * Every conditional row (capture target, create-if-missing, write position and
 * insert-after/before fields, append link, file opening) is an {#if} over the
 * $state choice proxy, so toggling a control updates in place.
 */
let {
	choice = $bindable(),
	app,
	plugin,
}: {
	choice: ICaptureChoice;
	app: App;
	plugin: ChoiceBuilderPlugin;
} = $props();

const templateFilePaths = $derived(
	plugin.getTemplateFiles().map((f) => f.path),
);
const formatSuggestContext = $derived(choice.propertyCapture ? "propertyValue" : "noteContent");
const formatSuggesters = $derived.by(() => {
	const context = formatSuggestContext;
	return [
	(el: HTMLInputElement | HTMLTextAreaElement) =>
		new FormatSyntaxSuggester(app, el, plugin, context),
	];
});

// An empty format captures {{VALUE}} on its own; `enabled` just mirrors whether
// there is text, so choices saved with the old toggle keep working.
const captureFormat = $derived(choice.format.enabled ? choice.format.format : "");

const selectionOptions = [
	{ value: "", label: "Follow global setting" },
	{ value: "enabled", label: "Use selection" },
	{ value: "disabled", label: "Ignore selection" },
];
const selectionOverride = $derived(
	typeof choice.useSelectionAsCaptureValue === "boolean"
		? choice.useSelectionAsCaptureValue
			? "enabled"
			: "disabled"
		: "",
);

function onSelectionChange(value: string) {
	if (value === "") {
		choice.useSelectionAsCaptureValue = undefined;
		return;
	}
	choice.useSelectionAsCaptureValue = value === "enabled";
}

function onTemplaterAfterCaptureChange(value: boolean) {
	if (!choice.templater) choice.templater = {};
	choice.templater.afterCapture = value ? "wholeFile" : "none";
}
</script>

<SettingGroup heading="Sync">
	<SettingItem name="Wait for Obsidian Sync" desc="Wait before checking the destination. Requires Obsidian Sync.">
		{#snippet control()}
			<Toggle checked={choice.waitForSync ?? false} onchange={(value) => (choice.waitForSync = value)} />
		{/snippet}
	</SettingItem>
	{#if choice.waitForSync}
		<SettingItem name="Timeout (seconds)">
			{#snippet control()}
				<input type="number" aria-label="Timeout (seconds)" min="1" step="1"
					value={choice.syncTimeoutSeconds ?? 10}
					onchange={(event) => {
						const field = event.currentTarget;
						choice.syncTimeoutSeconds = field.validity.valid && field.valueAsNumber >= 1 ? field.valueAsNumber : 10;
						field.value = String(choice.syncTimeoutSeconds);
					}} />
			{/snippet}
		</SettingItem>
		<SettingItem name="If synchronization fails">
			{#snippet control()}
				<Dropdown value={choice.syncFailureAction ?? "abort"}
					options={[{ value: "abort", label: "Abort" }, { value: "proceed", label: "Proceed anyway" }]}
					onchange={(value) => (choice.syncFailureAction = value === "proceed" ? "proceed" : "abort")} />
			{/snippet}
		</SettingItem>
		<SettingItem name="Copy to clipboard on failure" desc="Back up capture text even when proceeding. Replaces the clipboard, including any copied note link.">
			{#snippet control()}
				<Toggle checked={choice.copyToClipboardOnSyncFailure ?? true}
					onchange={(value) => (choice.copyToClipboardOnSyncFailure = value)} />
			{/snippet}
		</SettingItem>
	{/if}
</SettingGroup>

<SettingGroup heading="Location">
	<CaptureTargetSetting bind:choice {app} {plugin} />

	{#if !choice.captureToActiveFile}
		<SettingItem name="Create file if it doesn't exist">
			{#snippet control()}
				<Toggle bind:checked={choice.createFileIfItDoesntExist.enabled} />
			{/snippet}
		</SettingItem>

		{#if choice.createFileIfItDoesntExist.enabled}
			<LabeledField
				name="Create file with a template"
				desc="Path to the template QuickAdd applies to the new file."
				bodyVisible={choice.createFileIfItDoesntExist.createWithTemplate}
			>
				{#snippet control()}
					<Toggle
						bind:checked={choice.createFileIfItDoesntExist.createWithTemplate}
					/>
				{/snippet}
				{#snippet children(id)}
					<ValidatedInput
						{id}
						value={choice.createFileIfItDoesntExist.template}
						placeholder="Template path"
						{app}
						suggestions={templateFilePaths}
						maxSuggestions={50}
						validator={(raw) => validateTemplatePath(app, raw)}
						onChange={(value) =>
							(choice.createFileIfItDoesntExist.template = value.trim())}
					/>
				{/snippet}
			</LabeledField>
		{/if}
	{/if}
</SettingGroup>

<SettingGroup heading="Position">
	<WritePositionSetting bind:choice {app} {plugin} />
</SettingGroup>

<SettingGroup heading="Linking">
	<AppendLinkSetting bind:appendLink={choice.appendLink} fileLabel="captured" {app} />
	<SettingItem
		name="Copy link to clipboard"
		desc="Copy a link to the captured file after the Capture choice runs."
	>
		{#snippet control()}
			<Toggle
				checked={choice.copyLinkToClipboard ?? false}
				onchange={(value) => (choice.copyLinkToClipboard = value)}
			/>
		{/snippet}
	</SettingItem>
</SettingGroup>

<SettingGroup heading="Content">
	{#if !choice.propertyCapture}
	<SettingItem name="Task" desc="Formats the value as a task.">
		{#snippet control()}
			<Toggle bind:checked={choice.task} />
		{/snippet}
	</SettingItem>
	<SettingItem name="One entry per line" desc={"Writes the format once for each line of {{VALUE}}."}>
		{#snippet control()}
			<Toggle
				checked={choice.eachLine ?? false}
				onchange={(value) => (choice.eachLine = value)}
			/>
		{/snippet}
	</SettingItem>
	{/if}

	<LabeledField
		name="Capture format"
		desc={"Leave empty to capture {{VALUE}} on its own - what you type at the prompt, or the current selection."}
	>
		{#snippet children(id)}
			{#key formatSuggestContext}
				<ValidatedInput
					{id}
					inputKind="textarea"
					bind:value={
						() => captureFormat,
						(value) => (choice.format = { enabled: value.trim() !== "", format: value })
					}
					placeholder={choice.propertyCapture?.action === "addToList" ? "One item per line" : "{{VALUE}}"}
					makeSuggesters={formatSuggesters}
				/>
			{/key}
			<FormatTokenHint value={captureFormat} />
			<FormatPreviewField value={captureFormat} {app} {plugin} />
		{/snippet}
	</LabeledField>
</SettingGroup>

<SettingGroup heading="Behavior">
	{#if !choice.captureToActiveFile}
		<SettingItem name="Open" desc="Open the captured file.">
			{#snippet control()}
				<Toggle bind:checked={choice.openFile} />
			{/snippet}
		</SettingItem>
		{#if choice.openFile}
			<FileOpeningSetting bind:fileOpening={choice.fileOpening} contextLabel="captured" />
		{/if}
	{/if}

	<SettingItem
		name="Use editor selection as default value"
		desc={"Controls whether this Capture uses the current editor selection as {{VALUE}}. Does not affect {{SELECTED}}."}
	>
		{#snippet control()}
			<Dropdown
				value={selectionOverride}
				options={selectionOptions}
				onchange={onSelectionChange}
			/>
		{/snippet}
	</SettingItem>

	<!-- Deprecated: shown only to choices that already have it on, so they can
	     turn it off. -->
	{#if !choice.propertyCapture && choice.templater?.afterCapture === "wholeFile"}
	<SettingItem
		name="Run Templater on entire destination file after capture (deprecated)"
		desc="Will be removed in a future release. QuickAdd already runs Templater in what it captures. This also runs every <% %> elsewhere in the destination file, including inside code blocks."
	>
		{#snippet control()}
			<Toggle
				checked={choice.templater?.afterCapture === "wholeFile"}
				onchange={onTemplaterAfterCaptureChange}
			/>
		{/snippet}
	</SettingItem>
	{/if}

	<DateOriginSetting bind:dateOrigin={choice.dateOrigin} />

	<OnePageOverrideSetting bind:onePageInput={choice.onePageInput} />

	<CommandPaletteSetting
		bind:command={choice.command}
		bind:pickDayCommand={choice.pickDayCommand}
		name={choice.name}
		dateOrigin={choice.dateOrigin}
	/>

	<ChoiceIconSetting bind:icon={choice.icon} type={choice.type} {app} />
</SettingGroup>
