import type { App, Hotkey } from "obsidian";
import { Platform } from "obsidian";
import { getHotkeyManager, getObsidianCommands } from "../../utils/obsidianInternals";
import { openHotkeySettingsForCommand, openHotkeySettingsForHotkey } from "../../utils/openPluginSettings";
import { settingsStore } from "../../settingsStore";
import { HOTKEY_PRESET_GROUPS, fullCommandId } from "../../services/hotkeyPresetAssistantCommands";
import {
	buildReverseMap,
	computeHotkeyStatus,
	effectiveHotkeys,
	hotkeyKey,
	resolveHotkey,
	type BakedHotkeys,
	type StatusContext,
} from "../../services/hotkeyPresetAssistantStatus";
import { formatHotkeyChip } from "../../services/hotkeyPresetAssistantFormat";
import { applyHotkey, restoreDisplacedHotkey, saveHotkeys } from "../../services/hotkeyPresetAssistantActions";
import type {
	DisplacedCommand,
	HotkeyCommandDef,
	HotkeyGroupDef,
	HotkeyStatus,
	HotkeyStatusKind,
} from "../../types/hotkeyPresetAssistant";

const STATUS_PREFIX: Record<HotkeyStatusKind, string> = {
	set: "✅Set",
	custom: "🟢Custom",
	available: "🔵Available",
	"used-multi": "🔵Used",
	"used-single": "🟡Used",
	conflict1: "🔴Conflict",
	conflict2: "🔴Conflict",
	none: "—",
};

/**
 * Settings → QuickAdd → Hotkeys: lists QuickAdd's fixed commands with their
 * hotkey status and an opt-in "Apply recommended" per group, following
 * https://shichishima.github.io/obsidian-universal-cursor-hotkeys/for-developers/hotkey-preset-assistant
 *
 * Rebuilds its own subtree in place rather than asking the settings tab to
 * re-render the whole page: every status here is read live from Obsidian's
 * hotkey manager (never from `data.json`), so a local rebuild after each
 * click is enough, and it leaves the rest of the page (the mounted choice
 * list, in particular) untouched.
 */
export function renderHotkeyPresetAssistant(
	container: HTMLElement,
	app: App,
	pluginId: string,
): () => void {
	let destroyed = false;

	const ownNames = new Map<string, string>();
	for (const group of HOTKEY_PRESET_GROUPS) {
		for (const cmd of group.commands) {
			ownNames.set(fullCommandId(pluginId, cmd), cmd.name);
		}
	}
	const commandNameOf = (id: string): string =>
		ownNames.get(id) ?? getObsidianCommands(app)?.[id]?.name ?? id;

	function buildContext(): StatusContext | null {
		const hm = getHotkeyManager(app);
		if (!hm?.bake || !hm.setHotkeys || !hm.save) return null;
		hm.bake();
		const data: BakedHotkeys = { bakedIds: hm.bakedIds ?? [], bakedHotkeys: hm.bakedHotkeys ?? [] };
		return {
			data,
			reverseMap: buildReverseMap(data),
			knownCommandIds: new Set(Object.keys(getObsidianCommands(app) ?? {})),
			commandNameOf,
			isMacOS: Platform.isMacOS,
		};
	}

	function hotkeyPresetState() {
		return settingsStore.getState().hotkeyPresetAssistant;
	}

	function render(): void {
		if (destroyed) return;
		container.empty();
		container.addClass("qa-hpa");

		const ctx = buildContext();
		if (!ctx) {
			container.createEl("p", {
				cls: "qa-hpa-unavailable",
				text: "Hotkey status is unavailable in this version of Obsidian.",
			});
			return;
		}

		for (const group of HOTKEY_PRESET_GROUPS) renderGroup(group, ctx);
		renderDisplacedGroup(ctx);
	}

	function renderGroup(group: HotkeyGroupDef, ctx: StatusContext): void {
		const groupEl = container.createDiv({ cls: "qa-hpa-group" });
		const header = groupEl.createDiv({ cls: "qa-hpa-group-header" });
		const open = hotkeyPresetState().groupOpen[group.block] ?? group.defaultOpen;

		const toggle = header.createEl("button", { cls: "qa-hpa-toggle", text: open ? "▼" : "▶" });
		toggle.setAttribute("aria-label", open ? "Collapse" : "Expand");
		toggle.addEventListener("click", () => {
			const state = hotkeyPresetState();
			settingsStore.setState({
				hotkeyPresetAssistant: { ...state, groupOpen: { ...state.groupOpen, [group.block]: !open } },
			});
			render();
		});
		header.createSpan({ cls: "qa-hpa-heading", text: group.heading });

		const rows = group.commands.map((cmd) => ({
			cmd,
			status: computeHotkeyStatus(ctx, fullCommandId(pluginId, cmd), cmd.recommended),
		}));

		if (group.commands.some((cmd) => cmd.recommended !== null)) {
			const applyButton = header.createEl("button", {
				cls: "qa-hpa-apply mod-cta",
				text: "Apply recommended",
			});
			applyButton.disabled = !rows.some(
				(row) => row.status.action === "set" || row.status.action === "override",
			);
			applyButton.addEventListener("click", () => applyRecommendedToGroup(group));
		}

		if (!open) return;
		renderCommandTable(groupEl, rows, ctx);
	}

	function renderCommandTable(
		groupEl: HTMLElement,
		rows: { cmd: HotkeyCommandDef; status: HotkeyStatus }[],
		ctx: StatusContext,
	): void {
		const individualOpen = hotkeyPresetState().individualColumnOpen;
		const table = groupEl.createEl("table", { cls: "qa-hpa-table" });
		const headRow = table.createEl("thead").createEl("tr");
		headRow.createEl("th", { text: "Command" });
		headRow.createEl("th", { text: "Recommended Hotkey" });
		headRow.createEl("th", { text: "Current Hotkey" });
		headRow.createEl("th", { text: "Status" });
		const individualHeader = headRow.createEl("th", {
			cls: "qa-hpa-individual-header",
			text: `${individualOpen ? "▼" : "▶"}Individual`,
		});
		individualHeader.addEventListener("click", () => {
			const state = hotkeyPresetState();
			settingsStore.setState({
				hotkeyPresetAssistant: { ...state, individualColumnOpen: !individualOpen },
			});
			render();
		});

		const tbody = table.createEl("tbody");
		for (const { cmd, status } of rows) renderCommandRow(tbody, cmd, status, ctx, individualOpen);
	}

	function commandLink(cell: HTMLElement, name: string): void {
		const link = cell.createEl("a", { text: name, href: "#" });
		link.addEventListener("click", (event) => {
			event.preventDefault();
			openHotkeySettingsForCommand(app, name);
		});
	}

	/**
	 * `filterHotkey` defaults to `displayHotkey`, but the Recommended Hotkey
	 * column passes a resolved filter hotkey alongside the unresolved one it
	 * displays: resolving `Mod` before formatting would move it from its
	 * canonical leading position to wherever `Meta` sorts.
	 */
	function hotkeyChip(cell: HTMLElement, displayHotkey: Hotkey, filterHotkey: Hotkey = displayHotkey): void {
		const chip = cell.createEl("button", {
			cls: "qa-hpa-chip",
			text: formatHotkeyChip(displayHotkey, Platform.isMacOS),
		});
		chip.addEventListener("click", () => openHotkeySettingsForHotkey(app, filterHotkey));
	}

	function renderCommandRow(
		tbody: HTMLElement,
		cmd: HotkeyCommandDef,
		status: HotkeyStatus,
		ctx: StatusContext,
		individualOpen: boolean,
	): void {
		const fullId = fullCommandId(pluginId, cmd);
		const row = tbody.createEl("tr");

		commandLink(row.createEl("td"), cmd.name);

		const recommendedCell = row.createEl("td");
		if (cmd.recommended) {
			hotkeyChip(recommendedCell, cmd.recommended, resolveHotkey(cmd.recommended, ctx.isMacOS));
		} else {
			recommendedCell.createSpan({ text: "—" });
		}

		renderCurrentHotkeys(row.createEl("td"), cmd, fullId, ctx);
		renderStatus(row.createEl("td"), status);

		const individualCell = row.createEl("td", { cls: "qa-hpa-individual-cell" });
		if (!individualOpen) individualCell.addClass("qa-hpa-hidden");
		renderIndividualButton(individualCell, cmd, fullId, status);
	}

	function renderCurrentHotkeys(
		cell: HTMLElement,
		cmd: HotkeyCommandDef,
		fullId: string,
		ctx: StatusContext,
	): void {
		const current = effectiveHotkeys(ctx.data, fullId);
		if (current.length === 0) {
			cell.createSpan({ text: "—" });
			return;
		}

		const recommendedKey = cmd.recommended
			? hotkeyKey(resolveHotkey(cmd.recommended, ctx.isMacOS).modifiers, cmd.recommended.key)
			: null;
		const recommendedMatch = recommendedKey
			? current.find((hotkey) => hotkeyKey(hotkey.modifiers, hotkey.key) === recommendedKey)
			: undefined;
		const rest = current.filter((hotkey) => hotkey !== recommendedMatch);
		const shown = recommendedMatch ? [recommendedMatch, ...rest.slice(0, 1)] : current.slice(0, 2);

		for (const hotkey of shown) hotkeyChip(cell, hotkey);

		const remaining = current.length - shown.length;
		if (remaining > 0) {
			const more = cell.createEl("a", { cls: "qa-hpa-more", text: `+${remaining} more`, href: "#" });
			more.addEventListener("click", (event) => {
				event.preventDefault();
				openHotkeySettingsForCommand(app, cmd.name);
			});
		}
	}

	function renderStatus(cell: HTMLElement, status: HotkeyStatus): void {
		if (status.conflicts.length === 0) {
			cell.createSpan({ text: STATUS_PREFIX[status.kind] });
			return;
		}
		cell.createSpan({ text: `${STATUS_PREFIX[status.kind]}: ` });
		status.conflicts.forEach((conflict, index) => {
			if (index > 0) cell.createSpan({ text: ", " });
			commandLink(cell, conflict.name);
		});
	}

	function renderIndividualButton(
		cell: HTMLElement,
		cmd: HotkeyCommandDef,
		fullId: string,
		status: HotkeyStatus,
	): void {
		if (status.action === "set" || status.action === "override") {
			const button = cell.createEl("button", {
				text: status.action === "set" ? "Set" : "Override",
			});
			button.addEventListener("click", () => {
				if (!cmd.recommended) return;
				const result = applyHotkey(
					app,
					fullId,
					cmd.recommended,
					status.conflicts.map((conflict) => conflict.fullId),
				);
				saveHotkeys(app);
				persistDisplaced(
					result.displaced.map((displaced) => ({
						...displaced,
						byCommandId: cmd.id,
						byCommandName: cmd.name,
					})),
				);
				render();
			});
			return;
		}

		const button = cell.createEl("button", { cls: "qa-hpa-open", text: "Open →" });
		button.addEventListener("click", () => openHotkeySettingsForCommand(app, cmd.name));
	}

	function applyRecommendedToGroup(group: HotkeyGroupDef): void {
		const candidates: { fullId: string; hotkey: Hotkey; byCommandId: string; byCommandName: string }[] = [];
		for (const cmd of group.commands) {
			if (!cmd.recommended) continue;
			// Re-read baked data for every command: an earlier command in this
			// same batch may have taken a key away from (or displaced) a command
			// that this one also conflicts with.
			const ctx = buildContext();
			if (!ctx) break;
			const fullId = fullCommandId(pluginId, cmd);
			const status = computeHotkeyStatus(ctx, fullId, cmd.recommended);
			if (status.action !== "set" && status.action !== "override") continue;
			const result = applyHotkey(app, fullId, cmd.recommended, status.conflicts.map((c) => c.fullId));
			for (const displaced of result.displaced) {
				candidates.push({ ...displaced, byCommandId: cmd.id, byCommandName: cmd.name });
			}
		}
		saveHotkeys(app);
		persistDisplaced(candidates);
		render();
	}

	function persistDisplaced(
		candidates: { fullId: string; hotkey: Hotkey; byCommandId: string; byCommandName: string }[],
	): void {
		if (candidates.length === 0) return;
		const state = hotkeyPresetState();
		const additions: DisplacedCommand[] = [];
		const isDuplicate = (fullId: string, key: string, pool: { fullId: string; hotkey: Hotkey }[]): boolean =>
			pool.some((r) => r.fullId === fullId && hotkeyKey(r.hotkey.modifiers, r.hotkey.key) === key);

		for (const candidate of candidates) {
			const key = hotkeyKey(candidate.hotkey.modifiers, candidate.hotkey.key);
			if (isDuplicate(candidate.fullId, key, state.displaced) || isDuplicate(candidate.fullId, key, additions)) {
				continue;
			}
			additions.push({
				fullId: candidate.fullId,
				commandName: commandNameOf(candidate.fullId),
				hotkey: candidate.hotkey,
				byCommandId: candidate.byCommandId,
				byCommandName: candidate.byCommandName,
			});
		}
		if (additions.length === 0) return;
		settingsStore.setState({
			hotkeyPresetAssistant: { ...state, displaced: [...state.displaced, ...additions] },
		});
	}

	/** Drops any record whose original command already holds that hotkey again (e.g. the user rebound it by hand). */
	function cleanupDisplacedRecords(ctx: StatusContext): void {
		const state = hotkeyPresetState();
		const stillDisplaced = state.displaced.filter((record) => {
			const key = hotkeyKey(record.hotkey.modifiers, record.hotkey.key);
			return !effectiveHotkeys(ctx.data, record.fullId).some(
				(hotkey) => hotkeyKey(hotkey.modifiers, hotkey.key) === key,
			);
		});
		if (stillDisplaced.length === state.displaced.length) return;
		settingsStore.setState({ hotkeyPresetAssistant: { ...state, displaced: stillDisplaced } });
	}

	function renderDisplacedGroup(ctx: StatusContext): void {
		cleanupDisplacedRecords(ctx);
		const state = hotkeyPresetState();
		const groupEl = container.createDiv({ cls: "qa-hpa-group" });
		const header = groupEl.createDiv({ cls: "qa-hpa-group-header" });
		const open = state.displacedOpen;

		const toggle = header.createEl("button", { cls: "qa-hpa-toggle", text: open ? "▼" : "▶" });
		toggle.setAttribute("aria-label", open ? "Collapse" : "Expand");
		toggle.addEventListener("click", () => {
			settingsStore.setState({
				hotkeyPresetAssistant: { ...hotkeyPresetState(), displacedOpen: !open },
			});
			render();
		});
		header.createSpan({ cls: "qa-hpa-heading", text: "Displaced commands" });

		if (!open) return;

		const table = groupEl.createEl("table", { cls: "qa-hpa-table qa-hpa-displaced" });
		const headRow = table.createEl("thead").createEl("tr");
		headRow.createEl("th", { text: "Command" });
		headRow.createEl("th");
		headRow.createEl("th", { text: "Hotkey" });
		headRow.createEl("th", { text: "Displaced by" });
		headRow.createEl("th");

		const tbody = table.createEl("tbody");
		const displaced = hotkeyPresetState().displaced;
		if (displaced.length === 0) {
			const row = tbody.createEl("tr");
			row.createEl("td", { text: "No displaced commands.", attr: { colspan: "5" } });
			return;
		}

		for (const record of displaced) renderDisplacedRow(tbody, record);
	}

	function renderDisplacedRow(tbody: HTMLElement, record: DisplacedCommand): void {
		const row = tbody.createEl("tr");
		commandLink(row.createEl("td"), record.commandName);

		const assignCell = row.createEl("td");
		assignCell
			.createEl("button", { text: "Assign" })
			.addEventListener("click", () => openHotkeySettingsForCommand(app, record.commandName));

		hotkeyChip(row.createEl("td"), record.hotkey);
		commandLink(row.createEl("td"), record.byCommandName);

		const restoreCell = row.createEl("td");
		restoreCell.createEl("button", { text: "Restore" }).addEventListener("click", () => {
			restoreDisplacedHotkey(app, {
				fullId: record.fullId,
				hotkey: record.hotkey,
				byCommandFullId: fullCommandId(pluginId, { id: record.byCommandId }),
			});
			saveHotkeys(app);
			const state = hotkeyPresetState();
			settingsStore.setState({
				hotkeyPresetAssistant: {
					...state,
					displaced: state.displaced.filter((other) => other !== record),
				},
			});
			render();
		});
	}

	render();
	return () => {
		destroyed = true;
	};
}
