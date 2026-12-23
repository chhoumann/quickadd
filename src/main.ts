import type { TFile } from "obsidian";
import { Notice, Plugin } from "obsidian";
import { QuickAddSettingsTab } from "./quickAddSettingsTab";
import type { QuickAddSettings } from "./settings";
import { log } from "./logger/logManager";
import { ConsoleErrorLogger } from "./logger/consoleErrorLogger";
import { GuiLogger } from "./logger/guiLogger";
import { reportError } from "./utils/errorUtils";
import { registerUnhandledRejectionReporter } from "./utils/unhandledRejectionReporter";
import { openQuickAddSettings } from "./utils/openPluginSettings";
import { StartupMacroEngine } from "./engine/StartupMacroEngine";
import { ChoiceExecutor } from "./choiceExecutor";
import { createFormatterExecutionRuntime } from "./engine/formatterRuntime";
import type IChoice from "./types/choices/IChoice";
import { hasTemplateExtension, isPathWithinTemplateFolders, normalizeTemplateFolderPaths } from "./utils/templateFolderUtils";
import { openChoiceLauncher } from "./gui/suggesters/openChoiceLauncher";
import { QuickAddApi } from "./quickAddApi";
import migrate from "./migrations/migrate";
import { settingsStore } from "./settingsStore";
import { UpdateModal } from "./gui/UpdateModal/UpdateModal";
import { FieldSuggestionCache } from "./utils/FieldSuggestionCache";
import { FileIndex } from "./utils/vaultIndex/FileIndex";
import { TagIndex } from "./utils/vaultIndex/TagIndex";
import { interactivePromptServer } from "./interactive/interactivePromptServer";
import { parseSemver } from "./utils/semver";
import { registerQuickAddCliHandlers } from "./cli/registerQuickAddCliHandlers";
import { autoSyncEnabledProviders } from "./ai/modelSyncService";
import { QUICK_ADD_COMMAND_LABELS } from "./commandLabels";
import { PromptPeekSession } from "./gui/promptPeek/PromptPeekSession";
import { ingestImagesIntoActivePrompt as ingestPromptImages } from "./gui/imagePasteHandler";
import { setQuickAddInstance } from "./quickAddInstance";
import { registerQuickAddUri } from "./uri/registerQuickAddUri";
import { registerCoreCommands } from "./plugin/registerCoreCommands";
import { ChoiceCommandManager } from "./plugin/choiceCommandManager";
import { SettingsPersistence } from "./plugin/settingsPersistence";
import { createSettingsFileStorage } from "./plugin/settingsFileStorage";
import { scheduleStartupModelSync } from "./ai/startupModelSync";
import { keepFocusedFieldInView } from "./gui/keepFocusedFieldInView";
import { leaveBuilderPages } from "./gui/ChoiceBuilder/builderPage";
import { registerSaveOnExit } from "./plugin/registerSaveOnExit";
import { withDispatch } from "./engine/choiceChain";
import { removeComponentStyles } from "./gui/svelte/mountComponent";

export default class QuickAdd extends Plugin {
	settings: QuickAddSettings;
	private unsubscribeSettingsStore: () => void;
	/** Work started before unload can finish after it, and must not touch commands or settings then. */
	private unloaded = false;
	private readonly settingsPersistence = new SettingsPersistence({
		// Arrows, not bound methods: a test can replace loadData/saveData on the instance.
		loadData: () => this.loadData(),
		saveData: (data) => this.saveData(data),
		getSettings: () => this.settings,
		setSettings: (settings) => {
			this.settings = settings;
		},
		isUnloaded: () => this.unloaded,
		onChoicesReplacedFromDisk: (previousChoices) =>
			this.choiceCommands.replaceCommands(previousChoices),
		getFileStorage: () => createSettingsFileStorage(this.app, this.manifest),
		notify: (message, timeoutMs) => {
			new Notice(message, timeoutMs);
		},
	});
	private readonly choiceCommands = new ChoiceCommandManager(this, () => this.unloaded);
	private cachedApi: ReturnType<typeof QuickAddApi.GetApi> | null = null;

	get api(): ReturnType<typeof QuickAddApi.GetApi> {
		if (!this.cachedApi) {
			// Only the cached base executor runs with an empty dispatch so a first
			// read inside a command dispatch doesn't retain stale ancestry; per-call
			// executors read currentDispatch() live to preserve cycle detection.
			const baseExecutor = withDispatch(
				{ chain: [] },
				() => new ChoiceExecutor(this.app, this),
			);
			const createCallExecutor = () => new ChoiceExecutor(this.app, this);
			this.cachedApi = QuickAddApi.GetApi(
				this.app,
				this,
				baseExecutor,
				createFormatterExecutionRuntime(this.app, this),
				undefined,
				createCallExecutor,
			);
		}
		return this.cachedApi;
	}

	ingestImagesIntoActivePrompt(files: File[]) {
		return ingestPromptImages(files);
	}

	async onload() {
		log.logMessage("Loading QuickAdd");
		setQuickAddInstance(this);

		await this.loadSettings();
		settingsStore.replaceState(this.settings);
		this.unsubscribeSettingsStore = settingsStore.subscribe((settings) =>
			this.settingsPersistence.onStoreChange(settings),
		);

		registerCoreCommands(this);
		registerSaveOnExit(this, () => this.flushPendingSave());

		const cache = FieldSuggestionCache.getInstance();
		cache.startAutomaticCleanup((intervalId) =>
			this.registerInterval(intervalId),
		);
		cache.registerInvalidationListeners(this.app, (eventRef) =>
			this.registerEvent(eventRef),
		);

		this.addCommand({
			id: "openQuickAddSettings",
			name: QUICK_ADD_COMMAND_LABELS.openSettings,
			callback: () => {
				openQuickAddSettings(this.app, this.manifest.id);
			},
		});

		registerQuickAddUri(
			this,
			(name) => this.findChoiceByName(name),
			(name) => this.choiceCommands.warnIfChoiceNameAmbiguous(name),
		);

		log.register(new ConsoleErrorLogger()).register(new GuiLogger());

		// After the loggers: an unawaited QuickAdd rejection reports through the
		// same channel as every other failure.
		registerUnhandledRejectionReporter(this);
		keepFocusedFieldInView(this);

		if (this.settings.enableRibbonIcon) {
			this.addRibbonIcon("file-plus", "QuickAdd", () => {
				openChoiceLauncher(this, () => new ChoiceExecutor(this.app, this));
			});
		}

		const settingsTab = new QuickAddSettingsTab(this.app, this);
		this.addSettingTab(settingsTab);
		this.addCommand({
			id: "openAIAssistantSettings",
			name: QUICK_ADD_COMMAND_LABELS.openAISettings,
			callback: () => settingsTab.openAIAssistantPageFromCommand(),
		});

		// Everything from here on reads the choice tree, i.e. untrusted data.json.
		// Each step is isolated so a defect in that data costs one capability
		// instead of the whole plugin: a throwing onload leaves only "Plugin
		// failure: quickadd", with no commands, migrations, CLI or startup macros.
		this.choiceCommands.addCommandsForChoices(this.settings.choices);

		if (!this.settingsPersistence.isCorruptLoad()) {
			try {
				await migrate(this);
			} catch (err) {
				reportError(err, "QuickAdd could not run its settings migrations");
			}
		}

		const registerCli = () => {
			try {
				registerQuickAddCliHandlers(this);
			} catch (err) {
				reportError(err, "QuickAdd could not register its CLI handlers");
			}
		};

		if (this.app.workspace.layoutReady) {
			registerCli();
		} else {
			this.app.workspace.onLayoutReady(registerCli);
		}

		// Run startup macros after migrations are complete
		const launchStartupMacros = async () => {
			try {
				await new StartupMacroEngine(
					this.settings.choices,
					new ChoiceExecutor(this.app, this),
				).run();
			} catch (err) {
				reportError(err, "QuickAdd could not run its startup macros");
			}
		};

		if (this.app.workspace.layoutReady) {
			void launchStartupMacros();
		} else {
			this.app.workspace.onLayoutReady(launchStartupMacros);
		}

		// Keep AI provider model lists current without plugin releases: a quiet,
		// daily-throttled background sync for providers that opted in. Deferred
		// past layout-ready so it never competes with startup work, and cancelled
		// if this instance unloads first.
		if (!this.settingsPersistence.isCorruptLoad()) {
			scheduleStartupModelSync(this, () => {
				void autoSyncEnabledProviders(this.app);
			});

			this.announceUpdate();
		}
	}

	onunload() {
		log.logMessage("Unloading QuickAdd");
		this.unloaded = true;
		this.cachedApi = null;
		// Leave an open choice builder first, so its edits are in the write below.
		leaveBuilderPages(this.app);
		// Write any pending debounced change (e.g. a folder collapse) now, and
		// have the next load wait for that write, so a reload never loses it.
		this.settingsPersistence.flushOnUnload();
		this.unsubscribeSettingsStore?.call(this);

		const cache = FieldSuggestionCache.getInstance();
		cache.destroy();
		FileIndex.destroyInstance();
		TagIndex.destroyInstance();

		// Stop the interactive-prompt bridge (closes the localhost server and drops
		// any in-flight sessions) so nothing keeps listening after unload.
		interactivePromptServer.stop();
		PromptPeekSession.getActive()?.cancel();

		removeComponentStyles();

		// Loading QuickAdd again registers its own loggers and instance.
		log.clear();
		setQuickAddInstance(undefined);
	}

	async loadSettings() {
		await this.settingsPersistence.load();
	}

	/**
	 * Start the pending debounced settings write now. Returns the queued
	 * settings work, or null when there is none to wait for.
	 */
	flushPendingSave(): Promise<void> | null {
		return this.settingsPersistence.flushPendingSave();
	}

	/** Immediate, awaitable settings write (migrations rely on this). */
	async saveSettings() {
		await this.settingsPersistence.saveNow();
	}

	/** Obsidian calls this when `data.json` is newer than QuickAdd's last write. */
	async onExternalSettingsChange(): Promise<void> {
		await this.settingsPersistence.onExternalSettingsChange();
	}

	public addCommandForChoice(choice: IChoice) {
		this.choiceCommands.addCommandForChoice(choice);
	}

	public removeCommandForChoice(
		choice: IChoice,
		options?: { recursive?: boolean },
	) {
		this.choiceCommands.removeCommandForChoice(choice, options);
	}

	public getChoiceById(choiceId: string): IChoice {
		return this.choiceCommands.getChoiceById(choiceId);
	}

	public getChoiceByName(choiceName: string): IChoice {
		return this.choiceCommands.getChoiceByName(choiceName);
	}

	public findChoiceById(choiceId: string): IChoice | null {
		return this.choiceCommands.findChoiceById(choiceId);
	}

	public findChoiceByName(choiceName: string): IChoice | null {
		return this.choiceCommands.findChoiceByName(choiceName);
	}

	public getTemplateFiles(): TFile[] {
		const folders = normalizeTemplateFolderPaths(
			this.settings.templateFolderPaths,
		);
		// Only files the engine can actually resolve are useful suggestions; an
		// empty folder list means "suggest every template file in the vault".
		return this.app.vault
			.getFiles()
			.filter((file) => hasTemplateExtension(file.path))
			.filter((file) => isPathWithinTemplateFolders(file.path, folders));
	}

	private announceUpdate() {
		// Features ship as minor bumps, so a major or minor increase is announced;
		// patch-only bumps stay quiet. Unparseable versions show the update.
		const isFeatureUpdate = (
			currentVersion: string,
			previousVersion: string,
		): boolean => {
			const current = parseSemver(currentVersion);
			const previous = parseSemver(previousVersion);
			if (!current || !previous) return true;
			if (current.major !== previous.major)
				return current.major > previous.major;
			return current.minor > previous.minor;
		};

		const currentVersion = this.manifest.version;
		const knownVersion = this.settings.version;

		if (currentVersion === knownVersion) return;

		const preference = this.settings.announceUpdates;
		let shouldAnnounce = true;

		if (preference === "none") {
			shouldAnnounce = false;
		} else if (
			preference === "major" &&
			!isFeatureUpdate(currentVersion, knownVersion)
		) {
			shouldAnnounce = false;
		}

		this.settings.version = currentVersion;
		void this.saveSettings();

		if (!shouldAnnounce) return;

		const updateModal = new UpdateModal(this.app, knownVersion);
		updateModal.open();
	}
}
