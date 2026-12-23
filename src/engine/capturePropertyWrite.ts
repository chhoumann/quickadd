import type { App, TFile } from "obsidian";
import { MARKDOWN_FILE_EXTENSION_REGEX, VALUE_SYNTAX } from "../constants";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import type { CaptureChoiceFormatter } from "../formatters/captureChoiceFormatter";
import { restoreUserText } from "../formatters/helpers/userText";
import InputSuggester from "../gui/InputSuggester/inputSuggester";
import type { IChoiceExecutor } from "../IChoiceExecutor";
import { promptEngineChoice } from "../interactive/engineChoice";
import { routePrompt } from "../interactive/routePrompt";
import type { ChoiceEffect } from "../types/ChoiceOutcome";
import type { PropertyCapture } from "../types/choices/ICaptureChoice";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import { readNote } from "../utils/noteContent";
import { resolveObsidianPropertyType } from "../utils/obsidianPropertyTypes";
import { basenameWithoutMdOrCanvas } from "../utils/pathUtils";
import { inheritPropertyValueType } from "../utils/propertyCaptureFormat";
import { TemplatePropertyCollector } from "../utils/TemplatePropertyCollector";
import {
	createNoteAfterTemplaterTrigger,
	finishTemplaterExecution,
	isTemplaterTriggerOnCreateEnabled,
	overwriteTemplaterOnce,
	templaterParseTemplate,
} from "../utils/templaterIntegration";
import { coerceYamlValue } from "../utils/yamlValues";
import {
	capturesListItems,
	formatContainsPropertyToken,
	isEmptyCaptureListValue,
	planPropertyUpdate,
	readCaptureFrontmatter,
	resolveCapturePropertyKey,
	restorePropertyCaptureSeeds,
	seedPropertyCaptureVariables,
	serializeCaptureFrontmatter,
	snapshotPropertyCaptureSeeds,
	validatePropertyName,
	validatePropertyTarget,
} from "./captureProperty";
import { assignFrontmatterValue } from "./helpers/frontmatterPostProcessor";
import { createFileWithInput, getFileByPath } from "./vaultFiles";

export interface PropertyCaptureRun {
	app: App;
	choice: ICaptureChoice;
	config: PropertyCapture;
	formatter: CaptureChoiceFormatter;
	executor: IChoiceExecutor;
	filePath: string;
	fileAlreadyExists: boolean;
	/** What a new note holds before the property: its text, and the typed front matter its template collected. */
	renderNewNote: () => Promise<{ content: string; templateVars: Map<string, unknown> }>;
	/** Called once the note holds the capture, before anything that could still fail. */
	onCommit: () => void;
}

export type PropertyCaptureResult =
	/** The value adds nothing to the list, so no note was touched or created. */
	| { kind: "nothingToAdd"; file?: TFile }
	/** Templater emptied the value after the note was created, so the note has no capture. */
	| { kind: "createdWithoutCapture"; file: TFile }
	| { kind: "written"; file: TFile; key: string; effect: ChoiceEffect };

/** A property value on its way into the note, and how to fit it to the note's front matter. */
interface PropertyWrite {
	run: PropertyCaptureRun;
	key: string;
	/** Still holds Templater tags when {@link hasTemplater}. */
	rawValue: unknown;
	hasTemplater: boolean;
	/** The value `current` should have for the property. Throws when it does not fit. */
	plan: (current: Record<string, unknown>, value: unknown) => ReturnType<typeof planPropertyUpdate>;
}

/** Formats the capture as one property's value and writes it into the note's front matter. */
export async function captureToProperty(run: PropertyCaptureRun): Promise<PropertyCaptureResult> {
	const { app, choice, config, formatter, executor, filePath, fileAlreadyExists } = run;
	if (!MARKDOWN_FILE_EXTENSION_REGEX.test(filePath)) {
		throw new ChoiceAbortError("Property capture requires a Markdown note.");
	}
	if (!fileAlreadyExists && !choice.createFileIfItDoesntExist.enabled) {
		throw new ChoiceAbortError(`Target file missing: ${filePath}. Enable "Create file if it doesn't exist" or choose an existing file.`);
	}
	const file = fileAlreadyExists ? getFileByPath(app, filePath) : null;
	formatter.setTitle(basenameWithoutMdOrCanvas(filePath));
	if (file) formatter.setDestinationFile(file);
	else formatter.setDestinationSourcePath(filePath);

	const { content, templateVars } = file
		? { content: await readNote(app, file), templateVars: new Map<string, unknown>() }
		: await run.renderNewNote();
	const frontmatter = readCaptureFrontmatter(content);
	for (const [path, value] of templateVars) {
		assignFrontmatterValue(frontmatter, path.split(TemplatePropertyCollector.PATH_SEPARATOR), coerceYamlValue(value));
	}

	const key = resolveCapturePropertyKey(frontmatter, validatePropertyName(
		config.property.kind === "named"
			? await formatter.formatPropertyName(config.property.format)
			: await pickProperty(app, executor, Object.keys(frontmatter), config.createIfMissing),
	));
	const seeds = snapshotPropertyCaptureSeeds(executor.variables);
	try {
		const write = await formatPropertyWrite(run, key, frontmatter);
		return file
			? await updateNote(write, file, frontmatter)
			: await createNote(write, { content, frontmatter, hasTypedFrontmatter: templateVars.size > 0 });
	} finally {
		restorePropertyCaptureSeeds(executor.variables, seeds);
	}
}

/** Asks everything the format needs, before any note is written. */
async function formatPropertyWrite(
	run: PropertyCaptureRun,
	key: string,
	frontmatter: Record<string, unknown>,
): Promise<PropertyWrite> {
	const { app, choice, config, formatter, executor } = run;
	const registeredType = () => resolveObsidianPropertyType(app, key, { registeredOnly: true });
	const type = registeredType();
	const existing = Object.prototype.hasOwnProperty.call(frontmatter, key) ? frontmatter[key] : undefined;
	const inputType = type ??
		(typeof existing === "number" ? "number" : typeof existing === "boolean" ? "checkbox" : null);
	const format = choice.format.enabled ? choice.format.format : VALUE_SYNTAX;

	seedPropertyCaptureVariables(executor.variables, key, existing);
	const rawValue = await formatter.formatPropertyValue(inheritPropertyValueType(format, inputType), {
		listItems: capturesListItems({ key, action: config.action, registeredType: type, existing }),
		keepUserTextProtected: true,
	});
	// Raw-format detection covers the common case. The expansion flag covers
	// {{PROPERTY}} injected by macros, templates, or global variables.
	const compose = formatContainsPropertyToken(format) || formatter.consumePropertyTokenExpanded();
	return {
		run,
		key,
		rawValue,
		hasTemplater: typeof rawValue === "string" && rawValue.includes("<%"),
		plan: (current, value) =>
			planPropertyUpdate({ frontmatter: current, key, value, config, registeredType: registeredType(), compose }),
	};
}

/** The value to write, with Templater run on it for `file` when it holds tags. */
async function resolveValue({ run, rawValue, hasTemplater }: PropertyWrite, file: TFile | null): Promise<unknown> {
	if (typeof rawValue !== "string") return rawValue;
	if (!hasTemplater || !file) return restoreUserText(rawValue);
	const parsed = await templaterParseTemplate(run.app, rawValue, file, run.formatter);
	return restoreUserText(typeof parsed === "string" ? parsed : rawValue);
}

function addsNothing({ run }: PropertyWrite, value: unknown): boolean {
	return run.config.action === "addToList" && isEmptyCaptureListValue(value);
}

/** Plans again against the note as it is when Obsidian writes it, so a concurrent edit is kept. */
async function writeFrontmatter({ run, key, plan }: PropertyWrite, file: TFile, value: unknown): Promise<void> {
	await run.app.fileManager.processFrontMatter(file, (current: Record<string, unknown>) => {
		current[resolveCapturePropertyKey(current, key)] = plan(current, value);
	});
}

async function updateNote(
	write: PropertyWrite,
	file: TFile,
	frontmatter: Record<string, unknown>,
): Promise<PropertyCaptureResult> {
	const { app, formatter, onCommit } = write.run;
	const value = await resolveValue(write, file);
	// Refuses a value that does not fit before anything is written.
	write.plan(frontmatter, value);
	if (addsNothing(write, value)) {
		await finishTemplaterExecution(app, { owner: formatter });
		return { kind: "nothingToAdd", file };
	}

	const before = await readNote(app, file);
	await writeFrontmatter(write, file, value);
	onCommit();
	await finishTemplaterExecution(app, { owner: formatter });
	const effect = (await app.vault.read(file)) === before ? "unchanged" : "changed";
	return { kind: "written", file, key: write.key, effect };
}

async function createNote(
	write: PropertyWrite,
	note: { content: string; frontmatter: Record<string, unknown>; hasTypedFrontmatter: boolean },
): Promise<PropertyCaptureResult> {
	const { run, key, hasTemplater, plan } = write;
	const { app, choice, config, formatter, filePath, onCommit } = run;
	const { frontmatter } = note;
	const templated = choice.createFileIfItDoesntExist.createWithTemplate;
	const templaterFillsNote = templated || isTemplaterTriggerOnCreateEnabled(app);

	let writtenAtCreation = false;
	if (!hasTemplater) {
		const value = await resolveValue(write, null);
		const planned = plan(frontmatter, value);
		if (addsNothing(write, value)) return { kind: "nothingToAdd" };
		// Text a Templater run on the new note would execute waits for that run.
		if (!templaterFillsNote || !containsTemplaterTag(planned)) {
			frontmatter[key] = planned;
			writtenAtCreation = true;
		}
	} else if (!templaterFillsNote) {
		validatePropertyTarget({
			frontmatter,
			key,
			config,
			registeredType: resolveObsidianPropertyType(app, key, { registeredOnly: true }),
		});
	}

	const content = writtenAtCreation || note.hasTypedFrontmatter
		? serializeCaptureFrontmatter(note.content, frontmatter)
		: note.content;
	const create = () => createFileWithInput(app, filePath, content, { suppressTemplaterOnCreate: templated });
	const file = templated ? await create() : await createNoteAfterTemplaterTrigger(app, filePath, create);
	onCommit();

	let captured = true;
	if (templaterFillsNote || hasTemplater) {
		try {
			if (templated) await overwriteTemplaterOnce(app, file, { owner: formatter });
			const value = await resolveValue(write, file);
			captured = !addsNothing(write, value);
			if (captured) await writeFrontmatter(write, file, value);
			// Still refuses a target the value could not have gone into.
			else plan(readCaptureFrontmatter(await app.vault.read(file)), value);
		} catch (error) {
			await finishTemplaterExecution(app, { trigger: false, owner: formatter });
			throw error;
		}
	}
	await finishTemplaterExecution(app, { owner: formatter });
	return captured
		? { kind: "written", file, key, effect: "created" }
		: { kind: "createdWithoutCapture", file };
}

function containsTemplaterTag(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(containsTemplaterTag);
	return typeof value === "string" && value.includes("<%");
}

async function pickProperty(
	app: App,
	executor: IChoiceExecutor,
	noteKeys: string[],
	allowCreate: boolean,
): Promise<string> {
	const keys = noteKeys.filter((key) => key !== "__proto__").sort((a, b) => a.localeCompare(b));
	if (!allowCreate && keys.length === 0) {
		throw new ChoiceAbortError("The capture target has no properties. Enable 'Create property if missing' to add one.");
	}
	return routePrompt(executor, {
		remote: (provider) => promptEngineChoice(provider, {
			items: keys.map((key) => ({ value: key, title: key })),
			placeholder: "Property", allowCustomInput: allowCreate, what: "the property picker",
		}),
		headless: () => {
			throw new ChoiceAbortError("Property capture needs a property selection. Configure a named property or run with the ui flag.");
		},
		app: () => InputSuggester.Suggest(app, keys, keys, {
			placeholder: "Property", allowCustomValue: allowCreate,
			customValueLabel: (key) => `Create property: ${key}`,
			valueExists: (key) => keys.some((existing) => existing.trim().toLowerCase() === key.trim().toLowerCase()),
		}),
	});
}
