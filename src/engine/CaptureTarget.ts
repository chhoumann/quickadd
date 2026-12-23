import { type App, TFile } from "obsidian";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { normalizeMarkdownFilePath, stripLeadingSlash } from "./vaultFiles";
import { BASE_FILE_EXTENSION_REGEX, CANVAS_FILE_EXTENSION_REGEX, MARKDOWN_FILE_EXTENSION_REGEX } from "../constants";
import { getMarkdownFilesInFolder, getMarkdownFilesMatchingFilter, getMarkdownFilesWithProperty, isFolder } from "../utils/vaultQueries";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import { renderNotePathSuggestion } from "../gui/InputSuggester/renderNotePathSuggestion";
import invariant from "../utils/invariant";
import { readPreselectedCaptureTarget } from "../preflight/captureTargetKey";
import { normalizeGeneratedFilePath } from "../utils/generatedFilePath";
import { escapesVaultBoundary } from "../utils/vaultPathBoundary";
import { basenameWithoutMdOrCanvas } from "../utils/pathUtils";
import { routePrompt } from "../interactive/routePrompt";
import { promptEngineChoice } from "../interactive/engineChoice";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { captureCandidates, captureScopeFiles } from "./helpers/captureCandidates";
import { itemWithAlias } from "../utils/fileSyntax";
import { classifyCaptureTargetScope, markdownFilePathForFolderCandidate, type CaptureTargetScope } from "./helpers/captureTargetScope";
import { namesExistingNote, resolveCaptureTarget } from "./helpers/captureTargetResolution";
import { currentFile, missingCurrentNoteMessage } from "../utils/currentFile";

/** Works out which note a Capture writes to, asking when "Capture to" names a folder, tag or property. */
export class CaptureTarget {
	constructor(
		private readonly app: App,
		private readonly choice: ICaptureChoice,
		private readonly formatter: CaptureChoiceFormatter,
		private readonly executor: IChoiceExecutor,
	) {}

	/** The vault path to capture to. Refuses one outside the vault or without a usable name. */
	async resolvePath(): Promise<string> {
		if (this.choice.captureToActiveFile) {
			const activeFile = currentFile(this.app, this.executor);
			invariant(activeFile, () => missingCurrentNoteMessage(this.executor, "Cannot capture to active file - no active file."));
			return activeFile.path;
		}

		const preselected = this.preselectedPath();
		if (preselected !== null) return this.toFilePath(preselected);

		const formatted = await this.formatter.formatFileName(this.choice.captureTo, "captureTarget");
		// A periodic note is a file, even when a folder has its name.
		if (formatted === this.formatter.periodicNoteTarget?.path) {
			return this.toFilePath(`${formatted}.md`);
		}

		const target = resolveCaptureTarget(formatted, {
			getAbstractFileByPath: (path) => this.app.vault.getAbstractFileByPath(path),
			isFolder: (path) => isFolder(this.app, path),
		});
		switch (target.kind) {
			case "vault":
				return this.pickFromFolder("");
			case "folder":
				return this.pickFromFolder(`${target.folder}/`);
			case "filter":
				return this.pickFromSet(
					getMarkdownFilesMatchingFilter(this.app, target.filter),
					"No files matched the capture target filters.",
				);
			case "property":
				return this.pickFromSet(
					getMarkdownFilesWithProperty(this.app, target.field, target.value, target.filter),
					`No notes with property ${target.value === undefined ? target.field : `${target.field}=${target.value}`}.`,
				);
			case "file":
				return this.toFilePath(target.path);
		}
	}

	/** The vault path a "Capture to" format names, without asking for a note. */
	async formatPath(format: string): Promise<string> {
		return this.toFilePath(await this.formatter.formatFileName(format, "captureTarget"));
	}

	private get allowCreate(): boolean {
		return this.choice.createFileIfItDoesntExist?.enabled ?? false;
	}

	/**
	 * The note picked before the run (one-page form or CLI) through the reserved
	 * variable, or null. It is honoured only where the run would ask, and confined
	 * to what that picker offers, so a value injected across a trust boundary
	 * cannot redirect a capture into a definite file.
	 */
	private preselectedPath(): string | null {
		const preselected = readPreselectedCaptureTarget(this.executor.variables, this.choice.id);
		if (preselected === undefined) return null;
		const scope = classifyCaptureTargetScope(
			{
				isFolder: (path) => isFolder(this.app, path),
				markdownFileExists: (path) =>
					this.app.vault.getAbstractFileByPath(markdownFilePathForFolderCandidate(path)) instanceof TFile,
			},
			this.choice.captureTo ?? "",
			false,
		);
		return scope && this.confineToScope(scope, stripLeadingSlash(preselected));
	}

	/**
	 * A preselected path as the scope's picker would accept it: re-prefixed into a
	 * folder; for a filter, property or tag, a matched note, or with creation on a
	 * new name, but never an existing unmatched note. Null when outside the scope.
	 */
	private confineToScope(scope: CaptureTargetScope, path: string): string | null {
		if (scope.kind === "folder") {
			return path.startsWith(scope.folderPathSlash) ? path : `${scope.folderPathSlash}${path}`;
		}
		if (captureScopeFiles(this.app, scope).some((file) => file.path === path)) return path;
		return this.allowCreate && !this.namesVaultNote(path, this.vaultBasenames()) ? path : null;
	}

	/** Picks a note in a folder, or anywhere in the vault for `""`. */
	private async pickFromFolder(folderPathSlash: string): Promise<string> {
		const files = getMarkdownFilesInFolder(this.app, folderPathSlash);
		invariant(this.allowCreate || files.length > 0, `Folder ${folderPathSlash} is empty.`);

		const inFolder = (path: string) =>
			path.startsWith(folderPathSlash) ? path : `${folderPathSlash}${path}`;
		const picked = await this.pick(files, { nameIsTaken: (name) => this.pathIsTaken(inFolder(name)) });
		// A typed name may leave the folder out.
		return this.formatPath(inFolder(picked));
	}

	/** Picks from a vault-wide set (tag, property), showing full paths. */
	private async pickFromSet(files: TFile[], notFoundMessage: string): Promise<string> {
		invariant(this.allowCreate || files.length > 0, notFoundMessage);
		const basenames = this.vaultBasenames();
		return this.formatPath(
			await this.pick(files, {
				nameIsTaken: (name) => this.namesVaultNote(name, basenames),
				restrictToScope: true,
			}),
		);
	}

	/** Lowercased, for {@link namesVaultNote}. Built once per picker. */
	private vaultBasenames(): Set<string> {
		return new Set(this.app.vault.getMarkdownFiles().map((file) => file.basename.toLowerCase()));
	}

	/** Whether a typed name is an existing note's path, or its bare basename in any folder. */
	private namesVaultNote(name: string, basenames: Set<string>): boolean {
		return namesExistingNote(name, basenames, (path) => !!this.app.vault.getAbstractFileByPath(path));
	}

	/** Whether a file is at `path`, trying the note extensions when it has none. */
	private pathIsTaken(path: string): boolean {
		let normalized: string;
		try {
			normalized = normalizeGeneratedFilePath(path, "Capture target file path");
		} catch {
			return false;
		}
		const candidates = /\.(md|canvas)$/i.test(normalized)
			? [normalized]
			: [normalized, `${normalized}.md`, `${normalized}.canvas`];
		return candidates.some((candidate) => !!this.app.vault.getAbstractFileByPath(candidate));
	}

	/** `nameIsTaken` hides "Create new note" for a name that already is one. */
	private async pick(files: TFile[], options: {
		nameIsTaken: (name: string) => boolean;
		restrictToScope?: boolean;
	}): Promise<string> {
		const { allowCreate } = this;
		const { paths, labels, aliases, search } = captureCandidates(this.app, files);
		const existingLabels = new Set(labels.map((label) => label.toLowerCase()));
		const aliasNames = new Set(aliases.flat().map((alias) => alias.toLowerCase()));
		// Each search text ends with its path, where a row's path matches start.
		const pathOffsets = new Map(paths.map((path, index) => [path, search[index].length - path.length]));
		const nameIsTaken = (value: string) =>
			existingLabels.has(value.toLowerCase()) || options.nameIsTaken(value);
		const placeholder = allowCreate
			? "Choose a note or type to create one" : undefined;
		const selected = String(await routePrompt(this.executor, {
			remote: async (provider) => {
				const reply = await promptEngineChoice(provider, {
					items: paths.map((path, index) => ({ value: path, title: labels[index] ?? path })),
					placeholder,
					allowCustomInput: allowCreate,
					what: "the capture-target picker",
				});
				// The client matches titles only. A typed alias names its note, as in
				// the in-app picker, so capture into it rather than create a new one.
				const aliased = paths.includes(reply) ? undefined : itemWithAlias(paths, aliases, reply);
				if (aliased !== undefined) return aliased;
				// Folder replies are confined by their caller. Other scopes must
				// reject existing notes that were not offered by this picker.
				if (options.restrictToScope && !paths.includes(reply) && nameIsTaken(reply)) {
					throw new Error(
						`"${reply}" already exists but is not one of the notes this capture targets. ` +
						`Pick one of the offered notes, or type a name that does not exist yet.`,
					);
				}
				return reply;
			},
			headless: () => {
				throw new ChoiceAbortError(
					`'${this.choice.name}' needs to ask which note to capture into, but this run is non-interactive. ` +
						`Point "Capture to" at a specific file, or re-run with the ui flag.`,
				);
			},
			app: () => InputSuggester.Suggest(this.app, labels, paths, {
				placeholder,
				emptyStateText: allowCreate ? "Type a note name to create it" : undefined,
				renderItem: (path, el, matches) => renderNotePathSuggestion(el, path, this.app, {
					matches,
					pathOffset: pathOffsets.get(path) ?? 0,
				}),
				searchItems: search,
				aliases,
				allowCustomValue: allowCreate,
				customValueLabel: (value) => `Create new note: ${value}`,
				// An alias names its note, so typing one picks that note instead of
				// offering to create a new one.
				valueExists: (value) => aliasNames.has(value.toLowerCase()) || nameIsTaken(value),
			}),
		}));
		invariant(!!selected && selected.length > 0, "No file selected for capture.");
		return selected;
	}

	private toFilePath(path: string): string {
		const normalizedPath = normalizeGeneratedFilePath(
			stripLeadingSlash(path),
			"Capture target file path",
		);
		if (BASE_FILE_EXTENSION_REGEX.test(normalizedPath)) {
			throw new ChoiceAbortError(
				`Capture to '.base' files is not supported (${normalizedPath}). Use a Template choice instead.`,
			);
		}
		const finalPath = this.withNoteExtension(normalizedPath);

		// A formatted target like 'notes/.md' has no usable file name (e.g. an
		// optional token left empty). Fail clearly instead of creating it.
		const basename = basenameWithoutMdOrCanvas(finalPath);
		if (!basename.trim()) {
			throw new ChoiceAbortError(
				`Capture target file name is empty after formatting ('${finalPath}'). Make sure the tokens in 'Capture to' produce a value.`,
			);
		}

		// Contain the target before run()'s existence probe: normalizeGeneratedFilePath
		// leaves absolute/drive/UNC paths for this check, and `C:/secret.md` would
		// otherwise reach adapter.exists outside the vault on Windows.
		if (escapesVaultBoundary(finalPath)) {
			throw new ChoiceAbortError(
				`Refusing to capture to a file outside the vault: "${finalPath}".`,
			);
		}

		return finalPath;
	}

	private withNoteExtension(path: string): string {
		for (const pattern of [MARKDOWN_FILE_EXTENSION_REGEX, CANVAS_FILE_EXTENSION_REGEX]) {
			const extension = path.match(pattern)?.[0];
			if (extension) {
				return `${normalizeGeneratedFilePath(path.replace(pattern, ""), "Capture target file path")}${extension}`;
			}
		}
		return normalizeMarkdownFilePath("", path);
	}
}
