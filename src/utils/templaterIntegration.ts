import { normalizePath, type App, type EventRef, type TFile } from "obsidian";
import { getActiveMarkdownView } from "./activeMarkdownEditor";
import { log } from "../logger/logManager";
import { reportError } from "./errorUtils";
import { waitFor } from "./waitFor";
import { isRecord } from "./isRecord";
import { executeObsidianCommand, getCommunityPlugin } from "./obsidianInternals";

declare module "obsidian" {
	interface Workspace {
		on(name: "templater:overwrite-file", callback: (event: { file: TFile; content: string }) => void): EventRef;
	}
}

export type TemplaterPluginLike = {
	settings?: {
		trigger_on_file_creation?: boolean;
		auto_jump_to_cursor?: boolean;
	};
	templater?: {
		overwrite_file_commands?: (f: TFile) => Promise<void>;
		parse_template?: (
			opt: { target_file: TFile; run_mode: number; frontmatter?: Record<string, unknown> },
			content: string,
		) => Promise<string>;
		create_running_config?: (
			template_file: TFile | undefined,
			target_file: TFile,
			run_mode: number,
		) => { target_file: TFile; run_mode: number; frontmatter: Record<string, unknown> };
		files_with_pending_templates?: Set<string>;
		functions_generator?: { teardown?: () => Promise<void> };
	};
	editor_handler?: {
		plugin?: unknown;
		jump_to_next_cursor_location?: (
			file?: TFile | null,
			auto_jump?: boolean,
		) => Promise<void>;
	};
};

type CursorSnapshot = {
	line: number;
	ch: number;
};

type EditorSnapshot = {
	cursor: CursorSnapshot | null;
	value: string | null;
};

const TEMPLATER_CURSOR_MARKER_REGEX =
	/<%\s*tp\.file\.cursor\((?:-?[0-9]+(?:\.[0-9]+)?)?\)\s*%>/g;

function getActiveEditorSnapshot(
	app: App,
	file: TFile,
): EditorSnapshot {
	try {
		const view = getActiveMarkdownView(app);
		if (!view || view.file?.path !== file.path) {
			return { cursor: null, value: null };
		}

		const editor = view.editor;

		const cursor = editor?.getCursor?.();
		const cursorSnapshot =
			cursor &&
			typeof cursor.line === "number" &&
			typeof cursor.ch === "number"
				? { line: cursor.line, ch: cursor.ch }
				: null;

		const value =
			typeof editor?.getValue === "function" ? editor.getValue() : null;

		return { cursor: cursorSnapshot, value };
	} catch {
		return { cursor: null, value: null };
	}
}

function didCursorMove(
	before: CursorSnapshot | null,
	after: CursorSnapshot | null,
): boolean {
	return (
		before !== null &&
		after !== null &&
		(before.line !== after.line || before.ch !== after.ch)
	);
}

function countTemplaterCursorMarkers(value: string | null): number | null {
	if (typeof value !== "string") return null;
	return [...value.matchAll(TEMPLATER_CURSOR_MARKER_REGEX)].length;
}

function didConsumeTemplaterCursorMarker(
	before: string | null,
	after: string | null,
): boolean {
	const beforeMarkerCount = countTemplaterCursorMarkers(before);
	const afterMarkerCount = countTemplaterCursorMarkers(after);
	return (
		beforeMarkerCount !== null &&
		afterMarkerCount !== null &&
		beforeMarkerCount > afterMarkerCount
	);
}

function didTemplaterHandleCursor(
	before: EditorSnapshot,
	after: EditorSnapshot,
): boolean {
	return (
		didCursorMove(before.cursor, after.cursor) ||
		didConsumeTemplaterCursorMarker(before.value, after.value)
	);
}

/**
 * Waits until the filesystem reports a stable mtime for the file or the timeout
 * elapses, rather than an arbitrary debounce.
 */
async function waitForFileSettle(app: App, file: TFile, timeoutMs = 500) {
	try {
		const adapter = app.vault.adapter;
		if (!("stat" in adapter) || typeof adapter.stat !== "function") return;

		const firstStat = await adapter.stat(file.path);
		if (!firstStat) return; // Unable to get file info – skip waiting.
		let previousMtime = firstStat.mtime;
		const start = Date.now();

		// Poll with exponential backoff until the mtime is stable or we hit the timeout.
		let pollIntervalMs = 30;
		while (Date.now() - start < timeoutMs) {
			await waitFor(pollIntervalMs);
			const current = await adapter.stat(file.path);
			if (!current) return; // stat failed; abort waiting.
			if (current.mtime === previousMtime) return;
			previousMtime = current.mtime;
			pollIntervalMs = Math.min(pollIntervalMs * 2, 200);
		}
	} catch (err) {
		// Non-fatal – we'll fall back to immediate processing.
		log.logWarning(`waitForFileSettle: fallback due to adapter/stat failure – ${(err as Error).message}`);
	}
}

function getTemplaterPlugin(app: App): TemplaterPluginLike | null {
	const plugin = getCommunityPlugin(app, "templater-obsidian");
	return isRecord(plugin) ? plugin : null;
}

export function isTemplaterTriggerOnCreateEnabled(app: App): boolean {
	const plugin = getTemplaterPlugin(app);
	if (!plugin) return false;

	const legacySetting = plugin.settings?.trigger_on_file_creation;
	if (typeof legacySetting === "boolean") return legacySetting;

	const localSettings: unknown = app.loadLocalStorage?.("templater-local-settings");
	return (
		typeof localSettings === "object" &&
		localSettings !== null &&
		!Array.isArray(localSettings) &&
		"trigger_on_file_creation" in localSettings &&
		localSettings.trigger_on_file_creation === true
	);
}

type TemplaterCreateHandler = (...args: unknown[]) => unknown;
type TemplaterClassLike = { on_file_creation?: TemplaterCreateHandler };

/** Paths QuickAdd is creating right now, and Templater's handling of each. */
const awaitedCreates = new Map<string, Promise<unknown> | null>();
let createHook: { owner: TemplaterClassLike; original: TemplaterCreateHandler; wrapper: TemplaterCreateHandler } | null = null;

function hookTemplaterCreateHandler(owner: TemplaterClassLike, original: TemplaterCreateHandler): void {
	if (createHook) return;
	const wrapper: TemplaterCreateHandler = function (this: unknown, ...args: unknown[]) {
		const run = original.apply(this, args);
		// The note is the last argument in every Templater version (1.16 to 2.25).
		const path = (args[args.length - 1] as { path?: unknown } | undefined)?.path;
		if (typeof path === "string" && awaitedCreates.has(path)) awaitedCreates.set(path, Promise.resolve(run));
		return run;
	};
	owner.on_file_creation = wrapper;
	createHook = { owner, original, wrapper };
}

function unhookTemplaterCreateHandler(): void {
	if (!createHook || awaitedCreates.size > 0) return;
	// Leave a handler someone else installed after us in place.
	if (createHook.owner.on_file_creation === createHook.wrapper) {
		createHook.owner.on_file_creation = createHook.original;
	}
	createHook = null;
}

// The longest the previous polling wait could take; a stuck Templater run
// (for example a prompt left open) must not hold the capture forever.
const TEMPLATER_CREATE_WAIT_MS = 5000;

/**
 * Creates `path`, then returns once Templater's "Trigger on new file creation"
 * is done with it, so text QuickAdd adds next is not overwritten or reordered.
 *
 * Templater registers its static `Templater.on_file_creation` for the vault's
 * create event and looks it up on the class at each event. About 300 ms later
 * that handler decides by itself whether to render a folder template, run the
 * note's commands, or leave the note alone, and in the last case it signals
 * nothing. So, only while this note is created, the handler is wrapped: the
 * promise it returns for this path is awaited, and every other call (other
 * notes, sync, other plugins) passes through with its own result. If the
 * handler is missing or never ran for this path, the pending-set poll is used.
 */
export async function createNoteAfterTemplaterTrigger(
	app: App,
	requestedPath: string,
	create: () => Promise<TFile>,
): Promise<TFile> {
	// vault.create stores, and Templater receives, the normalized path; a
	// Canvas file card can name its note as "Notes//a.md" or "/Notes/a.md".
	const path = normalizePath(requestedPath);
	let owner: TemplaterClassLike | undefined;
	let original: unknown;
	try {
		owner = isTemplaterTriggerOnCreateEnabled(app)
			? getTemplaterPlugin(app)?.templater?.constructor as TemplaterClassLike | undefined
			: undefined;
		original = owner?.on_file_creation;
	} catch {
		owner = undefined;
	}
	const usable = !!owner && typeof original === "function" && !awaitedCreates.has(path);
	if (!usable) {
		const file = await create();
		await waitForTemplaterTriggerOnCreateToComplete(app, file);
		return file;
	}

	awaitedCreates.set(path, null);
	hookTemplaterCreateHandler(owner as TemplaterClassLike, original as TemplaterCreateHandler);
	let file: TFile;
	let run: Promise<unknown> | null;
	try {
		file = await create();
	} finally {
		// Obsidian emits "create" before vault.create resolves, so Templater has
		// been called for this note by now if it is listening.
		run = awaitedCreates.get(path) ?? null;
		awaitedCreates.delete(path);
		unhookTemplaterCreateHandler();
	}
	if (!run || file.path !== path) {
		await waitForTemplaterTriggerOnCreateToComplete(app, file);
		return file;
	}
	let timer: number | undefined;
	try {
		await Promise.race([
			run,
			new Promise<void>((resolve) => { timer = window.setTimeout(resolve, TEMPLATER_CREATE_WAIT_MS); }),
		]);
	} catch (err) {
		log.logWarning(`Templater failed on new note ${file.path}: ${(err as Error).message}`);
	} finally {
		window.clearTimeout(timer);
	}
	return file;
}

async function waitForTemplaterTriggerOnCreateToComplete(
	app: App,
	file: TFile,
	opts: { timeoutMs?: number; appearTimeoutMs?: number } = {},
): Promise<void> {
	if (file.extension !== "md") return;
	if (!isTemplaterTriggerOnCreateEnabled(app)) return;

	const plugin = getTemplaterPlugin(app);
	const pendingFiles = plugin?.templater?.files_with_pending_templates;
	if (!(pendingFiles instanceof Set)) {
		await waitForFileToStopChanging(app, file, {
			timeoutMs: opts.timeoutMs ?? 5000,
			gracePeriodMs: opts.appearTimeoutMs ?? 2500,
			quietPeriodMs: 200,
		});
		return;
	}

	const { timeoutMs = 5000, appearTimeoutMs = 2500 } = opts;
	const start = Date.now();

	while (Date.now() - start < appearTimeoutMs) {
		if (pendingFiles.has(file.path)) break;
		await waitFor(50);
	}

	while (Date.now() - start < timeoutMs) {
		if (!pendingFiles.has(file.path)) break;
		await waitFor(50);
	}

	await waitForFileSettle(app, file, 800);
}

type TemplaterFileCreationSuppressionState = {
	count: number;
	hadPathInitially: boolean;
};

const templaterFileCreationSuppressions = new Map<
	string,
	TemplaterFileCreationSuppressionState
>();
let activeTemplaterFileCreationSuppressions = 0;
let templaterTeardownLock: Promise<void> | null = null;

type PendingParseState = {
	owners: Set<object>;
	activeParses: number;
	shouldTrigger: boolean;
};

const DEFAULT_PARSE_OWNER: object = {};
const pendingParseStates = new WeakMap<App, PendingParseState>();
const deferredTeardowns = new WeakMap<App, { trigger: boolean; context: string }>();

function getOrCreatePendingParseState(app: App): PendingParseState {
	let state = pendingParseStates.get(app);
	if (!state) {
		state = { owners: new Set(), activeParses: 0, shouldTrigger: false };
		pendingParseStates.set(app, state);
	}
	return state;
}

function hasActiveParseState(app: App): boolean {
	const parseState = pendingParseStates.get(app);
	return !!parseState && (parseState.owners.size > 0 || parseState.activeParses > 0);
}

function isTemplaterTeardownBlocked(
	app: App,
	plugin: TemplaterPluginLike,
): boolean {
	if (activeTemplaterFileCreationSuppressions > 0) return true;
	const pendingFiles = plugin.templater?.files_with_pending_templates;
	if (pendingFiles instanceof Set && pendingFiles.size !== 0) return true;
	return hasActiveParseState(app);
}

// Templater waits ~300ms before checking `files_with_pending_templates` in its
// on-create handler. We hold the entry slightly longer to ensure the bypass is
// observed.
// Tested with templater-obsidian v2.x; may need adjustment if Templater internals
// change.
const TEMPLATER_PENDING_CHECK_BUFFER_MS = 350;

async function teardownTemplater(
	app: App,
	plugin: TemplaterPluginLike,
	options: { trigger: boolean; context: string },
): Promise<void> {
	while (templaterTeardownLock) {
		await templaterTeardownLock;
	}

	// Re-check after acquiring the lock: a suppression, pending file task, or
	// nested parse may have started while this call waited.
	if (isTemplaterTeardownBlocked(app, plugin)) {
		if (
			activeTemplaterFileCreationSuppressions > 0 ||
			hasActiveParseState(app)
		) {
			const existing = deferredTeardowns.get(app);
			deferredTeardowns.set(app, {
				trigger: (existing?.trigger ?? false) || options.trigger,
				context: options.context,
			});
		} else {
			// Blocked only by Templater's own pending files (or a suppression
			// hold that will trigger teardown when it removes its entry).
			deferredTeardowns.delete(app);
		}
		return;
	}

	const deferred = deferredTeardowns.get(app);
	deferredTeardowns.delete(app);
	const shouldTrigger = options.trigger || (deferred?.trigger ?? false);

	templaterTeardownLock = (async () => {
		try {
			if (shouldTrigger) {
				app.workspace?.trigger?.("templater:all-templates-executed");
			}
			await plugin.templater?.functions_generator?.teardown?.();
		} catch (err) {
			log.logWarning(
				`${options.context}: teardown failed – ${(err as Error).message}`,
			);
		}
	})();

	try {
		await templaterTeardownLock;
	} finally {
		templaterTeardownLock = null;
	}
}

async function maybeTeardownTemplaterAfterSuppression(
	app: App,
	plugin: TemplaterPluginLike,
): Promise<void> {
	await teardownTemplater(app, plugin, {
		trigger: true,
		context: "withTemplaterFileCreationSuppressed",
	});
}

async function flushDeferredTeardown(
	app: App,
	plugin: TemplaterPluginLike,
): Promise<void> {
	const deferred = deferredTeardowns.get(app);
	if (!deferred) return;
	deferredTeardowns.delete(app);
	await teardownTemplater(app, plugin, deferred);
}

export async function withTemplaterFileCreationSuppressed<T>(
	app: App,
	filePath: string,
	fn: () => Promise<T>,
): Promise<T> {
	const plugin = getTemplaterPlugin(app);
	const pendingFiles = plugin?.templater?.files_with_pending_templates;
	if (
		!plugin ||
		!isTemplaterTriggerOnCreateEnabled(app) ||
		!(pendingFiles instanceof Set)
	) {
		return await fn();
	}

	activeTemplaterFileCreationSuppressions++;

	let state = templaterFileCreationSuppressions.get(filePath);
	if (!state) {
		state = {
			count: 0,
			hadPathInitially: pendingFiles.has(filePath),
		};
		templaterFileCreationSuppressions.set(filePath, state);

		if (!state.hadPathInitially) {
			pendingFiles.add(filePath);
		}
	}

	state.count++;

	let fnSucceeded = false;
	try {
		const result = await fn();
		fnSucceeded = true;
		return result;
	} finally {
		state.count--;
		activeTemplaterFileCreationSuppressions--;

		if (state.count <= 0) {
			templaterFileCreationSuppressions.delete(filePath);

			if (!state.hadPathInitially) {
				if (fnSucceeded) {
					const minHoldMs = TEMPLATER_PENDING_CHECK_BUFFER_MS;
					await waitFor(minHoldMs);
				}

				pendingFiles.delete(filePath);

				// By temporarily adding entries to Templater's internal Set, we can
				// prevent its own teardown from firing when other tasks finish.
				// When the Set is empty again (and no suppressions are active),
				// emulate the "all templates executed" teardown to avoid leaving
				// internal state around.
				await maybeTeardownTemplaterAfterSuppression(app, plugin);
			} else if (
				activeTemplaterFileCreationSuppressions === 0 &&
				deferredTeardowns.has(app)
			) {
				await flushDeferredTeardown(app, plugin);
			}
		}
	}
}

export async function waitForFileToStopChanging(
	app: App,
	file: TFile,
	opts: {
		timeoutMs?: number;
		quietPeriodMs?: number;
		gracePeriodMs?: number;
	} = {},
): Promise<void> {
	const {
		timeoutMs = 2000,
		quietPeriodMs = 150,
		gracePeriodMs = 800,
	} = opts;

	try {
		const adapter = app.vault.adapter;
		if (!("stat" in adapter) || typeof adapter.stat !== "function") return;

		const firstStat = await adapter.stat(file.path);
		if (!firstStat) return;

		let lastMtime = firstStat.mtime;
		let lastChangeAt = Date.now();
		let sawExternalChange = false;
		const start = lastChangeAt;

		let pollIntervalMs = 50;
		while (Date.now() - start < timeoutMs) {
			await waitFor(pollIntervalMs);
			const current = await adapter.stat(file.path);
			if (!current) return;

			const now = Date.now();
			if (current.mtime !== lastMtime) {
				sawExternalChange = true;
				lastMtime = current.mtime;
				lastChangeAt = now;
				pollIntervalMs = 50;
				continue;
			}

			if (sawExternalChange) {
				if (now - lastChangeAt >= quietPeriodMs) return;
			} else {
				if (now - start >= gracePeriodMs) return;
			}

			pollIntervalMs = Math.min(Math.floor(pollIntervalMs * 1.5), 200);
		}
	} catch (err) {
		log.logWarning(
			`waitForFileToStopChanging: fallback due to adapter/stat failure – ${(err as Error).message}`,
		);
	}
}

const templaterRenderLocks = new Map<string, Promise<void>>();

async function withTemplaterFileLock<T>(
	filePath: string,
	fn: () => Promise<T>,
): Promise<T> {
	const previous = templaterRenderLocks.get(filePath) ?? Promise.resolve();
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = () => resolve();
	});

	const chain = previous
		.catch(() => undefined)
		.then(() => current);

	templaterRenderLocks.set(filePath, chain);

	chain
		.finally(() => {
			if (templaterRenderLocks.get(filePath) === chain) {
				templaterRenderLocks.delete(filePath);
			}
		})
		.catch(() => undefined);

	await previous.catch(() => undefined);
	try {
		return await fn();
	} finally {
		release();
	}
}

export async function overwriteTemplaterOnce(
	app: App,
	file: TFile,
	opts: { skipIfNoTags?: boolean; postWait?: boolean; owner?: object } = {},
): Promise<boolean> {
	if (file.extension !== "md") return false;

	const plugin = getTemplaterPlugin(app);
	const templater = plugin?.templater;
	const overwrite = templater?.overwrite_file_commands;
	if (!plugin || !templater || typeof overwrite !== "function") return false;

	const { skipIfNoTags = true, postWait = true } = opts;

	return await withTemplaterFileLock(file.path, async () => {
		// Ensure the initial QuickAdd write is flushed & stable on disk.
		await waitForFileSettle(app, file);

		let original: string;
		try {
			original = await app.vault.read(file);
		} catch (err) {
			reportError(
				err as Error,
				`overwriteTemplaterOnce: failed to read ${file.path} before render`,
			);
			return false;
		}

		if (skipIfNoTags && !original.includes("<%")) {
			return false;
		}

		let renderedContent: string | null = null;
		const listener = app.workspace.on("templater:overwrite-file", (event: { file: TFile; content: string }) => {
			if (event.file.path === file.path) renderedContent = event.content;
		});
		try {
			// Preserve Templater's internal `this` context.
			await overwrite.call(templater, file);
			// overwrite_file_commands already triggered templater:all-templates-executed
			// and ran teardown, so settle this owner (or all non-nested parses).
			const state = pendingParseStates.get(app);
			if (state) {
				if (opts.owner) {
					state.owners.delete(opts.owner);
				} else if (state.activeParses === 0) {
					state.owners.clear();
				}
				if (state.owners.size === 0 && state.activeParses === 0) {
					pendingParseStates.delete(app);
				} else {
					state.shouldTrigger = false;
				}
			}
			const pendingFiles = templater.files_with_pending_templates;
			if (
				activeTemplaterFileCreationSuppressions === 0 &&
				!(pendingFiles instanceof Set && pendingFiles.size !== 0)
			) {
				deferredTeardowns.delete(app);
			}
			const cursorHandled = didConsumeTemplaterCursorMarker(
				renderedContent, getActiveEditorSnapshot(app, file).value,
			);
			if (postWait) {
				await waitForFileSettle(app, file, 800);
			}
			return cursorHandled;
		} catch (err) {
			// Templater catches template errors itself: it shows a notice and skips
			// the write. An error that reaches here can come after the rendered note
			// was saved, so leave the note as it is.
			reportError(err as Error, `Templater failed on ${file.path}`);
			return false;
		} finally {
			app.workspace.offref(listener);
		}
	});
}

export async function templaterParseTemplate(
	app: App,
	templateContent: string,
	targetFile: TFile,
	owner: object = DEFAULT_PARSE_OWNER,
) {
	if (targetFile.extension !== "md") return templateContent;

	const plugin = getTemplaterPlugin(app);
	const templater = plugin?.templater;
	const parseTemplate = templater?.parse_template;
	if (!plugin || !templater || typeof parseTemplate !== "function")
		return templateContent;

	// Prefer Templater's create_running_config, which fills any fields newer
	// versions require; fall back to a manual config for older versions.
	const createConfig = templater.create_running_config;
	const config =
		typeof createConfig === "function"
			? createConfig.call(templater, undefined, targetFile, 4)
			: // `run_mode: 4` = RunMode.DynamicProcessor
			// `frontmatter: {}` required since Templater 2.18.0
			{ target_file: targetFile, run_mode: 4, frontmatter: {} };

	const state = templateContent.includes("<%")
		? getOrCreatePendingParseState(app)
		: undefined;
	if (state) {
		state.owners.add(owner);
		state.activeParses++;
	}
	try {
		return await parseTemplate.call(templater, config, templateContent);
	} finally {
		if (state) {
			state.activeParses = Math.max(0, state.activeParses - 1);
			if (state.owners.size === 0 && state.activeParses === 0) {
				pendingParseStates.delete(app);
			}
		}
	}
}

export function hasPendingTemplaterExecution(
	app: App,
	owner: object = DEFAULT_PARSE_OWNER,
): boolean {
	return pendingParseStates.get(app)?.owners.has(owner) ?? false;
}

/**
 * Finishes a direct `templaterParseTemplate` run once QuickAdd has committed
 * its write (or tears down registered hooks without firing them when `trigger`
 * is false). Defers teardown while an enclosing parse or write is still active.
 */
export async function finishTemplaterExecution(
	app: App,
	options: { trigger?: boolean; owner?: object } = {},
): Promise<void> {
	const owner = options.owner ?? DEFAULT_PARSE_OWNER;
	const state = pendingParseStates.get(app);
	if (!state?.owners.has(owner)) return;

	state.owners.delete(owner);
	if (options.trigger ?? true) {
		state.shouldTrigger = true;
	}
	if (state.owners.size > 0 || state.activeParses > 0) return;

	pendingParseStates.delete(app);

	const plugin = getTemplaterPlugin(app);
	if (!plugin) return;

	await teardownTemplater(app, plugin, {
		trigger: state.shouldTrigger,
		context: "finishTemplaterExecution",
	});
}

export async function jumpToNextTemplaterCursorIfPossible(
	app: App,
	file: TFile,
): Promise<boolean> {
	if (file.extension !== "md") return false;
	if (app.workspace.getActiveFile()?.path !== file.path) return false;

	const plugin = getTemplaterPlugin(app);
	const autoJumpEnabled = !!plugin?.settings?.auto_jump_to_cursor;
	const editorHandler = plugin?.editor_handler;
	const jump = editorHandler?.jump_to_next_cursor_location;

	if (!autoJumpEnabled) return false;
	const beforeJump = getActiveEditorSnapshot(app, file);

	if (typeof jump === "function") {
		try {
			// Preserve Templater's internal `this` context.
			await jump.call(editorHandler, file, true);
			return didTemplaterHandleCursor(
				beforeJump,
				getActiveEditorSnapshot(app, file),
			);
		} catch (err) {
			log.logWarning(
				`jumpToNextTemplaterCursorIfPossible: API failed – ${(err as Error).message}`,
			);
		}
	}

	try {
		const commandRan = executeObsidianCommand(
			app,
			"templater-obsidian:jump-to-next-cursor-location",
		);
		if (!commandRan) return false;
		return didTemplaterHandleCursor(
			beforeJump,
			getActiveEditorSnapshot(app, file),
		);
	} catch {
		// no-op
	}
	return false;
}
