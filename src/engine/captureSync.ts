import { Modal, Notice, type App } from "obsidian";
import { getInternalPlugin } from "../utils/obsidianInternals";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";

interface SyncInstance {
	getStatus?: () => string;
	server?: { isConnected?: () => boolean };
}

export async function waitForSync(app: App, seconds = 10): Promise<string | null> {
	const timeout = Number.isFinite(seconds) && seconds >= 1 ? seconds : 10;
	const deadline = Date.now() + timeout * 1000;
	let readySince: number | undefined;
	while (Date.now() < deadline) {
		try {
			const plugin = getInternalPlugin(app, "sync");
			if (!plugin?.enabled) return "Obsidian Sync is unavailable or disabled.";
			const sync = plugin.instance as SyncInstance | undefined;
			const status = sync?.getStatus?.();
			if (status === "paused") return "Obsidian Sync is paused.";
			if (status === "error") return "Obsidian Sync reported an error.";
			if (sync && (!status || !["syncing", "uninitialized", "disconnected", "synced"].includes(status))) {
				return "Cannot verify Obsidian Sync status.";
			}
			// A cold start can report synced while the server is still connecting.
			if (status === "synced" && sync?.server?.isConnected?.() === true) {
				readySince ??= Date.now();
				if (Date.now() - readySince >= 250) return null;
			} else {
				readySince = undefined;
			}
		} catch {
			return "Cannot verify Obsidian Sync status.";
		}
		await new Promise(resolve => setTimeout(resolve, Math.min(100, deadline - Date.now())));
	}
	return `Obsidian Sync timed out after ${timeout}s.`;
}

async function backup(app: App, text: string): Promise<string> {
	if (!text.trim()) return "No text to copy.";
	try {
		await navigator.clipboard.writeText(text);
		return "Capture copied to clipboard.";
	} catch {
		const modal = new Modal(app);
		modal.titleEl.setText("Clipboard unavailable — copy your capture manually");
		const field = modal.contentEl.createEl("textarea");
		field.value = text;
		field.readOnly = true;
		field.rows = 8;
		field.addClass("qa-validated-input-full-width");
		modal.open();
		field.select();
		return "Clipboard unavailable. Copy the text from the recovery dialog.";
	}
}

export async function checkCaptureSync(app: App, choice: ICaptureChoice, text: string) {
	const failure = await waitForSync(app, choice.syncTimeoutSeconds);
	if (!failure) return;
	const copy = choice.copyToClipboardOnSyncFailure !== false;
	if (choice.syncFailureAction !== "proceed") {
		throw new ChoiceAbortError(copy ? failure + " " + await backup(app, text) : failure);
	}
	new Notice(failure + " Proceeding anyway. Sync conflicts are possible.", 6000);
	// Delay backup so a CLIPBOARD token reads the original and copy-link cannot overwrite it.
	if (copy) return async () => { new Notice(await backup(app, text), 6000); };
}
