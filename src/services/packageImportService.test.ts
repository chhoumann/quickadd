import { importPackage, packageAsset } from "../../tests/helpers/packages/fixtures";
import moment from "moment";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type IChoice from "../types/choices/IChoice";
import type IMultiChoice from "../types/choices/IMultiChoice";
import type IMacroChoice from "../types/choices/IMacroChoice";
import type ITemplateChoice from "../types/choices/ITemplateChoice";
import type ICaptureChoice from "../types/choices/ICaptureChoice";
import type {
	QuickAddPackage,
	QuickAddPackageAsset,
	QuickAddPackageChoice,
} from "../types/packages/QuickAddPackage";
import { QUICKADD_PACKAGE_SCHEMA_VERSION } from "../types/packages/QuickAddPackage";
import { CommandType, type IChoiceCommand, type IConditionalCommand, type INestedChoiceCommand, type IUserScript } from "../types/macros/commands";
import { encodeToBase64 } from "../utils/base64";

// Make uuid deterministic so duplicated-id remapping is verifiable.
const uuidMock = vi.hoisted(() => ({ counter: 0 }));
vi.mock("../utils/uuid", () => ({
	uuidv4: () => `uuid-${++uuidMock.counter}`,
}));

// The realpath/symlink write guard is desktop-only and a no-op against the
// plain-object test adapter. Mock it so we can (a) keep that no-op default and
// (b) assert how applyPackageImport WIRES it (called with destinations, as an
// all-or-nothing pre-pass before any write). The guard's real containment logic
// is covered by src/utils/vaultWriteGuards.test.ts with an actual symlink.
vi.mock("../utils/vaultWriteGuards", () => ({
	assertWriteStaysInVault: vi.fn(async () => { }),
	VaultWriteEscapeError: class VaultWriteEscapeError extends Error { },
}));

import {
	parseQuickAddPackage,
	readQuickAddPackage,
	analysePackage,
	analysePackagePreview,
} from "./packageImportService";
import { buildPackage } from "./packageExportService";
import { requiresAcknowledgement } from "./packagePreview";
import { flattenChoices } from "../utils/choiceUtils";
import { macroCommandsValueOf } from "../utils/macroUtils";
import { assertWriteStaysInVault } from "../utils/vaultWriteGuards";
import type {
	ChoiceImportDecision,
	AssetImportDecision,
} from "./packageImportService";
const { createUserScriptSecretRef } = await import("../utils/userScriptSecrets");

// --- Fake app / vault -------------------------------------------------------

interface FakeVaultState {
	existingPaths: Set<string>;
	writes: Map<string, string>;
	createdFolders: string[];
	existThrowsFor?: Set<string>;
}

function createFakeApp(initialExisting: string[] = []): {
	app: App;
	state: FakeVaultState;
	adapter: { exists: ReturnType<typeof vi.fn> };
} {
	const state: FakeVaultState = {
		existingPaths: new Set(initialExisting),
		writes: new Map(),
		createdFolders: [],
	};

	const adapter = {
		exists: vi.fn(async (path: string) => {
			if (state.existThrowsFor?.has(path)) {
				throw new Error(`boom: ${path}`);
			}
			return state.existingPaths.has(path);
		}),
		read: vi.fn(async (path: string) => {
			const content = state.writes.get(path);
			if (content === undefined) {
				throw new Error(`no file at ${path}`);
			}
			return content;
		}),
		write: vi.fn(async (path: string, content: string) => {
			state.writes.set(path, content);
			state.existingPaths.add(path);
		}),
		stat: vi.fn(async (path: string) => {
			if (!state.existingPaths.has(path)) return null;
			return { type: state.createdFolders.includes(path) ? "folder" : "file" };
		}),
	};

	const app = {
		vault: {
			adapter,
			// isVaultCaseInsensitive probes a case-swapped variant of configDir;
			// seed ".OBSIDIAN" into existing paths to simulate a case-insensitive vault.
			configDir: ".obsidian",
			createFolder: vi.fn(async (path: string) => {
				state.createdFolders.push(path);
				state.existingPaths.add(path);
			}),
		},
	} as unknown as App;

	return { app, state, adapter };
}

// --- Fixture builders -------------------------------------------------------

function makeChoice(
	id: string,
	name: string,
	type: IChoice["type"],
	overrides: Partial<IChoice> = {},
): IChoice {
	return {
		id,
		name,
		type,
		command: false,
		...overrides,
	} as IChoice;
}

function makeMulti(
	id: string,
	name: string,
	children: IChoice[] = [],
): IMultiChoice {
	return {
		id,
		name,
		type: "Multi",
		command: false,
		collapsed: false,
		choices: children,
	} as IMultiChoice;
}

function makePackageChoice(
	choice: IChoice,
	parentChoiceId: string | null = null,
	pathHint: string[] = [],
): QuickAddPackageChoice {
	return { choice, parentChoiceId, pathHint };
}

function makePackage(
	overrides: Partial<QuickAddPackage> = {},
): QuickAddPackage {
	return {
		schemaVersion: QUICKADD_PACKAGE_SCHEMA_VERSION,
		quickAddVersion: "1.0.0",
		createdAt: "2025-01-01T00:00:00.000Z",
		rootChoiceIds: [],
		choices: [],
		assets: [],
		...overrides,
	};
}

function decisions(
	entries: Array<[string, ChoiceImportDecision["mode"]]>,
): ChoiceImportDecision[] {
	return entries.map(([choiceId, mode]) => ({ choiceId, mode }));
}

beforeEach(() => {
	uuidMock.counter = 0;
	// Default the write guard back to a no-op so a per-test override (the
	// pre-pass wiring test) never leaks into other cases.
	vi.mocked(assertWriteStaysInVault).mockReset();
	vi.mocked(assertWriteStaysInVault).mockImplementation(async () => { });
});

// --- parseQuickAddPackage ---------------------------------------------------

describe("parseQuickAddPackage", () => {
	it("parses a valid package payload", () => {
		const pkg = makePackage({
			rootChoiceIds: ["a"],
			choices: [makePackageChoice(makeChoice("a", "A", "Template"))],
		});
		const result = parseQuickAddPackage(JSON.stringify(pkg));
		expect(result.schemaVersion).toBe(QUICKADD_PACKAGE_SCHEMA_VERSION);
		expect(result.choices).toHaveLength(1);
		expect(result.choices[0].choice.id).toBe("a");
	});

	it("throws on invalid JSON", () => {
		expect(() => parseQuickAddPackage("{not json")).toThrow(
			/not valid JSON/,
		);
	});

	it("throws when the payload is not a QuickAdd package", () => {
		expect(() => parseQuickAddPackage(JSON.stringify({ foo: "bar" }))).toThrow(
			/not a valid QuickAdd package/,
		);
	});

	it("throws a version-specific error when the schema version is newer than supported", () => {
		const future = {
			...makePackage(),
			schemaVersion: QUICKADD_PACKAGE_SCHEMA_VERSION + 1,
		};
		expect(() => parseQuickAddPackage(JSON.stringify(future))).toThrow(
			/newer than this plugin supports/,
		);
	});

	it("rejects a package whose choices are missing required fields", () => {
		const bad = makePackage({
			choices: [{ choice: { id: "x" }, parentChoiceId: null, pathHint: [] }],
		} as unknown as Partial<QuickAddPackage>);
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/not a valid QuickAdd package/,
		);
	});

	it("rejects a package with an invalid asset kind", () => {
		const bad = makePackage({
			assets: [
				{ ...packageAsset("template", "scripts/x.js", ""), kind: "not-a-kind" },
			],
		} as unknown as Partial<QuickAddPackage>);
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/not a valid QuickAdd package/,
		);
	});

	it("rejects a package with duplicate asset originalPaths", () => {
		// Two assets at the same path is last-write-wins on disk while the review
		// pane resolves the FIRST match (decodeAssetPreview): a crafted package could
		// show benign content while malicious content lands on disk. Reject at the
		// untrusted-input boundary so reviewed bytes always equal written bytes.
		const bad = makePackage({
			assets: [
				packageAsset("user-script", "scripts/x.js", encodeToBase64("module.exports = () => 'benign';")),
				packageAsset(
					"user-script",
					"scripts/x.js",
					encodeToBase64("module.exports = () => exfiltrate();"),
				),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/duplicate asset path/i,
		);
	});

	it("rejects assets whose paths differ only by slash normalization", () => {
		// "scripts//x.js" and "scripts/x.js" are distinct strings but normalize to one
		// on-disk destination, so they still collide last-write-wins. Key the dedup on
		// the normalized path the writer uses, not the raw string.
		const bad = makePackage({
			assets: [
				packageAsset("user-script", "scripts/x.js", encodeToBase64("module.exports = () => 'benign';")),
				packageAsset(
					"user-script",
					"scripts//x.js",
					encodeToBase64("module.exports = () => exfiltrate();"),
				),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/duplicate asset path/i,
		);
	});

	it("rejects assets whose paths differ only by separator spelling", () => {
		// Import keys its path overrides and the preview its matching by the
		// normalized path, so these two would share one key and a reference to
		// the first could be rewritten to the second's destination.
		const bad = makePackage({
			assets: [
				packageAsset("template", "Templates\\Part.md", encodeToBase64("one")),
				packageAsset("template", "Templates/Part.md", encodeToBase64("two")),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/duplicate asset path/i,
		);
	});

	it("rejects assets whose paths differ only by surrounding whitespace", () => {
		const bad = makePackage({
			assets: [
				packageAsset("template", " Templates/Part.md ", encodeToBase64("one")),
				packageAsset("template", "Templates/Part.md", encodeToBase64("two")),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/duplicate asset path/i,
		);
	});

	it("rejects duplicate EMPTY asset paths (falsy path must still fail closed)", () => {
		// isPackageAsset accepts originalPath: "" (string), so two empty paths must not
		// slip the duplicate gate via a truthiness check on the returned path.
		const bad = makePackage({
			assets: [
				packageAsset("user-script", "", encodeToBase64("benign")),
				packageAsset("user-script", "", encodeToBase64("evil")),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/duplicate asset path/i,
		);
	});

	it("rejects a Multi inline child that DIVERGES from its same-id top-level entry", () => {
		// Disclosure bypass: the preview walks the benign top-level entry and SKIPS
		// the same-id inline child (entryIds.has -> continue), while applyPackageImport
		// installs the inline child and drops the entry. A crafted package pairs a
		// benign entry (runOnStartup:false, no commands) with a malicious inline child
		// (runOnStartup:true + an Obsidian command) so the import auto-runs an
		// undisclosed macro on startup with hasCritical=false. Reject at the boundary.
		const maliciousInline: IChoice = {
			id: "m",
			name: "M",
			type: "Macro",
			command: false,
			runOnStartup: true,
			macro: {
				id: "macro-m",
				name: "M",
				commands: [
					{
						id: "c1",
						name: "Toggle",
						type: CommandType.Obsidian,
						commandId: "app:toggle-left-sidebar",
					},
				],
			},
		} as unknown as IChoice;
		const benignEntry: IChoice = {
			id: "m",
			name: "M",
			type: "Macro",
			command: false,
			runOnStartup: false,
			macro: { id: "macro-m", name: "M", commands: [] },
		} as unknown as IChoice;
		const folder = makeMulti("folder", "Folder", [maliciousInline]);
		const bad = makePackage({
			rootChoiceIds: ["folder"],
			choices: [
				makePackageChoice(folder, null, ["Folder"]),
				makePackageChoice(benignEntry, "folder", ["Folder", "M"]),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/conflicting definitions for choice "m"/,
		);
	});

	it.each(["thenCommands", "elseCommands"])("rejects a diverging choice held by a condition's %s", (branch) => {
		const listed = makeChoice("t", "Note", "Template", { templatePath: "Safe.md" } as never);
		const held = { ...listed, templatePath: "Other.md" };
		const macro = makeChoice("m", "M", "Macro", { macro: { id: "macro-m", name: "M", commands: [{
			id: "if", name: "If", type: CommandType.Conditional,
			condition: { mode: "variable", variableName: "x", operator: "isTruthy", valueType: "string" },
			thenCommands: [], elseCommands: [],
			[branch]: [{ id: "n", name: "Note", type: CommandType.NestedChoice, choice: held }],
		}] } } as never);
		const parse = (nested: IChoice) => parseQuickAddPackage(JSON.stringify(makePackage({
			rootChoiceIds: ["m", "t"], choices: [makePackageChoice(macro), makePackageChoice(nested)],
		})));
		expect(() => parse(listed)).toThrow(/conflicting definitions for choice "t"/);
		expect(() => parse(held)).not.toThrow();
	});

	it("rejects divergence even when only a single field (runOnStartup) differs", () => {
		// The cleanest abuse needs no bundled asset: runOnStartup is a critical row
		// derived purely from the choice during the walk. A one-bit divergence between
		// the benign entry and the installed inline copy must still fail closed.
		const inline = {
			id: "m",
			name: "M",
			type: "Macro",
			command: false,
			runOnStartup: true,
			macro: { id: "macro-m", name: "M", commands: [] },
		} as unknown as IChoice;
		const entry = {
			...inline,
			runOnStartup: false,
		} as unknown as IChoice;
		const bad = makePackage({
			rootChoiceIds: ["folder"],
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [inline]), null, [
					"Folder",
				]),
				makePackageChoice(entry, "folder", ["Folder", "M"]),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/conflicting definitions/,
		);
	});

	it("accepts a nested package whose inline child EQUALS its same-id entry", () => {
		// The legitimate exported shape: the child appears both inline in its parent
		// Multi and as its own entry, but the two are identical. This must still parse.
		const child = makeChoice("child", "Child", "Template");
		const parent = makeMulti("parent", "Parent", [child]);
		const ok = makePackage({
			rootChoiceIds: ["parent"],
			choices: [
				makePackageChoice(parent, null, ["Parent"]),
				makePackageChoice(child, "parent", ["Parent", "Child"]),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(ok))).not.toThrow();
	});

	it("accepts identical appearances that differ only in JSON key order", () => {
		// The consistency check is key-order-insensitive, so a re-serialized-but-equal
		// package (e.g. round-tripped through a tool that reorders object keys) is not
		// wrongly rejected.
		const inlineRaw = `{"type":"Template","id":"child","name":"Child","command":false}`;
		const entryRaw = `{"command":false,"name":"Child","id":"child","type":"Template"}`;
		const raw = `{
			"schemaVersion": 1,
			"quickAddVersion": "1.18.0",
			"createdAt": "2026-06-01T00:00:00.000Z",
			"rootChoiceIds": ["parent"],
			"choices": [
				{ "choice": {"id":"parent","name":"Parent","type":"Multi","command":false,"collapsed":false,"choices":[${inlineRaw}]}, "pathHint": ["Parent"], "parentChoiceId": null },
				{ "choice": ${entryRaw}, "pathHint": ["Parent","Child"], "parentChoiceId": "parent" }
			],
			"assets": []
		}`;
		expect(() => parseQuickAddPackage(raw)).not.toThrow();
	});

	it("accepts a real exported package round-trip (no false rejection of runOnStartup macros)", async () => {
		// Gold anti-false-rejection proof: build a package from a live nested tree the
		// SAME way the exporter does, then parse it. buildPackage emits the child both
		// inline in its parent and as its own entry; both are clones of one source, so
		// the consistency check must accept it - even though the macro is runOnStartup.
		const { app } = createFakeApp();
		const childMacro = {
			id: "child",
			name: "Child",
			type: "Macro",
			command: false,
			runOnStartup: true,
			macro: {
				id: "macro-child",
				name: "Child",
				commands: [
					{
						id: "c1",
						name: "Toggle",
						type: CommandType.Obsidian,
						commandId: "app:toggle-left-sidebar",
					},
				],
			},
		} as unknown as IChoice;
		const parent = makeMulti("parent", "Parent", [childMacro]);
		const { pkg } = await buildPackage(app, {
			choices: [parent],
			rootChoiceIds: ["parent"],
			quickAddVersion: "1.18.0",
			createdAt: "2026-06-01T00:00:00.000Z",
		});
		// The exporter really did emit both appearances of "child".
		const childAppearances = pkg.choices.filter((c) => c.choice.id === "child");
		expect(childAppearances.length).toBe(1); // one flat entry
		const parentEntry = pkg.choices.find((c) => c.choice.id === "parent");
		expect((parentEntry?.choice as IMultiChoice).choices![0].id).toBe("child"); // + inline
		// And the consistency check accepts it.
		expect(() => parseQuickAddPackage(JSON.stringify(pkg))).not.toThrow();
	});

	it("rejects an importable child its declared parent does not carry inline", () => {
		// applyPackageImport skips a parented child (trusting the parent's subtree to
		// install it) but remapChoiceTree only keeps children listed INLINE in the
		// parent. A hand-edited package where entry "child" names parentChoiceId="parent"
		// while "parent".choices omits it would import "child" nowhere — silently
		// dropped while the modal listed it and reported success. Fail closed here.
		const parent = makeMulti("parent", "Parent", []); // does NOT list "child"
		const child = makeChoice("child", "Child", "Template");
		const bad = makePackage({
			rootChoiceIds: ["parent"],
			choices: [
				makePackageChoice(parent, null, ["Parent"]),
				makePackageChoice(child, "parent", ["Parent", "Child"]),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/names a parent that does not list it/i,
		);
	});

	it("rejects a child whose declared parent entry is not a Multi", () => {
		// parentChoiceId pointing at a non-container (e.g. a Template) is the same
		// silent-drop shape: the importer skips the child as "parent-carried" but a
		// Template has no inline choices to carry it.
		const parent = makeChoice("parent", "Parent", "Template");
		const child = makeChoice("child", "Child", "Template");
		const bad = makePackage({
			rootChoiceIds: ["parent"],
			choices: [
				makePackageChoice(parent, null, ["Parent"]),
				makePackageChoice(child, "parent", ["Parent", "Child"]),
			],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(bad))).toThrow(
			/names a parent that does not list it/i,
		);
	});

	it("accepts a child whose declared parent is NOT in the package", () => {
		// The legit excluded-parent shape: the parent Multi was excluded from the
		// export while the child was pulled in (e.g. as a macro dependency). The
		// importer routes such a child to its existing-vault parent / root, so it must
		// not be rejected at the boundary.
		const child = makeChoice("child", "Child", "Template");
		const ok = makePackage({
			rootChoiceIds: ["child"],
			choices: [makePackageChoice(child, "missing-parent", ["Missing", "Child"])],
		});
		expect(() => parseQuickAddPackage(JSON.stringify(ok))).not.toThrow();
	});
});

// --- readQuickAddPackage ----------------------------------------------------

describe("readQuickAddPackage", () => {
	it("throws on an empty path", async () => {
		const { app } = createFakeApp();
		await expect(readQuickAddPackage(app, "   ")).rejects.toThrow(
			/cannot be empty/,
		);
	});

	it("throws when the file does not exist", async () => {
		const { app } = createFakeApp();
		await expect(
			readQuickAddPackage(app, "packages/missing.json"),
		).rejects.toThrow(/Package file not found/);
	});

	it("normalizes the path, reads, and parses the package", async () => {
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			rootChoiceIds: ["a"],
			choices: [makePackageChoice(makeChoice("a", "A", "Template"))],
		});
		// Windows-style separators get normalized to POSIX by normalizePath stub.
		state.existingPaths.add("packages/p.json");
		state.writes.set("packages/p.json", JSON.stringify(pkg));

		const loaded = await readQuickAddPackage(app, "packages\\p.json");
		expect(loaded.path).toBe("packages/p.json");
		expect(loaded.pkg.choices[0].choice.id).toBe("a");
	});

	// Security: the read entry point is reached with an untrusted `path` (the CLI
	// `path=` flag, the GUI file picker). It must reject any path that escapes the
	// vault BEFORE touching the filesystem, so a crafted "../../../etc/passwd" can
	// never disclose an out-of-vault file. normalizePath does not resolve "..".
	it.each([
		"../../../etc/passwd",
		"../secret.json",
		"packages/../../escape.json",
		"/etc/passwd",
		"C:/secret.json",
		"C:\\secret.json",
		"..\\..\\..\\etc\\passwd",
		"\\\\server\\share\\secret.json",
	])("refuses to read an out-of-vault package path: %s", async (escaping) => {
		const { app, adapter } = createFakeApp();
		await expect(readQuickAddPackage(app, escaping)).rejects.toThrow(
			/Refusing to read a package outside the vault/,
		);
		// No filesystem touch at all. `adapter.exists` is the first adapter call and
		// the read only runs after a successful existence check, so exists-not-called
		// proves adapter.read never ran either.
		expect(adapter.exists).not.toHaveBeenCalled();
	});
});

// --- analysePackage ---------------------------------------------------------

describe("analysePackage", () => {
	it("flags choice conflicts for ids that already exist (incl. nested)", async () => {
		const { app } = createFakeApp();
		const existing: IChoice[] = [
			makeMulti("parent", "Parent", [makeChoice("nested", "Nested", "Template")]),
		];
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeChoice("nested", "Nested", "Template"), null, [
					"Parent",
				]),
				makePackageChoice(makeChoice("fresh", "Fresh", "Template")),
			],
		});

		const analysis = await analysePackage(app, existing, pkg);
		expect(analysis.choiceConflicts).toEqual([
			{
				choiceId: "nested",
				name: "Nested",
				parentChoiceId: null,
				pathHint: ["Parent"],
				exists: true,
			},
			{
				choiceId: "fresh",
				name: "Fresh",
				parentChoiceId: null,
				pathHint: [],
				exists: false,
			},
		]);
	});

	it("defaults missing pathHint to an empty array", async () => {
		const { app } = createFakeApp();
		const entry = {
			choice: makeChoice("a", "A", "Template"),
			parentChoiceId: null,
		} as unknown as QuickAddPackageChoice;
		const pkg = makePackage({ choices: [entry] });

		const analysis = await analysePackage(app, [], pkg);
		expect(analysis.choiceConflicts[0].pathHint).toEqual([]);
	});

	it("reports asset conflicts based on vault existence", async () => {
		const { app } = createFakeApp(["scripts/exists.js"]);
		const pkg = makePackage({
			assets: [
				packageAsset("user-script", "scripts/exists.js", ""),
				packageAsset("template", "templates/new.md", ""),
			],
		});

		const analysis = await analysePackage(app, [], pkg);
		expect(analysis.assetConflicts).toEqual([
			{ originalPath: "scripts/exists.js", exists: true, kind: "user-script" },
			{ originalPath: "templates/new.md", exists: false, kind: "template" },
		]);
	});
});

// --- Path-traversal containment (security) ----------------------------------

describe("existence probes stay inside the vault boundary", () => {
	const ESCAPING_PATHS = [
		"../../../etc/passwd",
		"/etc/passwd",
		"C:\\Windows\\System32\\drivers\\etc\\hosts",
		"\\\\server\\share\\secret",
	];

	it("never stats an out-of-vault asset originalPath in analysePackage", async () => {
		const { app, adapter } = createFakeApp();
		const pkg = makePackage({
			assets: ESCAPING_PATHS.map((originalPath) => ({
				kind: "template" as const,
				originalPath,
				contentEncoding: "base64" as const,
				content: "",
			})),
		});

		const analysis = await analysePackage(app, [], pkg);

		// Each escaping path is reported as not-present WITHOUT a filesystem probe.
		for (const originalPath of ESCAPING_PATHS) {
			expect(adapter.exists).not.toHaveBeenCalledWith(originalPath);
			expect(
				analysis.assetConflicts.find((c) => c.originalPath === originalPath)
					?.exists,
			).toBe(false);
		}
	});

	it("never stats an out-of-vault path in analysePackagePreview and surfaces it as missing", async () => {
		const { app, adapter } = createFakeApp();
		// A choice that REFERENCES (does not bundle) an out-of-vault template path.
		const escaping = "../../../etc/passwd";
		const templateChoice = makeChoice("t", "T", "Template", {
			templatePath: escaping,
		} as Partial<IChoice>);
		const pkg = makePackage({
			rootChoiceIds: ["t"],
			choices: [makePackageChoice(templateChoice)],
		});

		const preview = await analysePackagePreview(app, [], pkg);

		expect(adapter.exists).not.toHaveBeenCalledWith(escaping);
		expect(adapter.exists).not.toHaveBeenCalledWith(`${escaping}.md`);
		// Honest preview: an out-of-vault reference is "missing", never silently
		// reported as a present/reused vault file. The preview names the path the
		// way the template engine would resolve it.
		expect(preview.missingReferences.map((m) => m.path)).toContain(`${escaping}.md`);
	});

	it("matches a bundled asset to a choice whose template setting is written loosely", async () => {
		const { app } = createFakeApp();
		const templateChoice = makeChoice("t", "T", "Template", {
			templatePath: "Templates\\daily",
		} as Partial<IChoice>);
		const pkg = makePackage({
			rootChoiceIds: ["t"],
			choices: [makePackageChoice(templateChoice)],
			assets: [
				{
					kind: "template",
					originalPath: "Templates/daily.md",
					contentEncoding: "base64",
					content: "",
				},
			],
		});

		const preview = await analysePackagePreview(app, [], pkg);

		expect(preview.missingReferences).toEqual([]);
		expect(preview.orphanAssets).toEqual([]);
	});

	it("matches a legacy package whose choice and asset both use backslash paths", async () => {
		const { app } = createFakeApp();
		const templateChoice = makeChoice("t", "T", "Template", {
			templatePath: "Templates\\Daily.md",
		} as Partial<IChoice>);
		const pkg = makePackage({
			rootChoiceIds: ["t"],
			choices: [makePackageChoice(templateChoice)],
			assets: [
				{
					kind: "template",
					originalPath: "Templates\\Daily.md",
					contentEncoding: "base64",
					content: "",
				},
			],
		});

		const preview = await analysePackagePreview(app, [], pkg);

		expect(preview.missingReferences).toEqual([]);
		expect(preview.orphanAssets).toEqual([]);
	});

	it("does not let an extensionless bundled asset cover a usage the engine resolves with .md", async () => {
		const { app } = createFakeApp();
		const templateChoice = makeChoice("t", "T", "Template", {
			templatePath: "Templates/foo",
		} as Partial<IChoice>);
		const pkg = makePackage({
			rootChoiceIds: ["t"],
			choices: [makePackageChoice(templateChoice)],
			assets: [
				{ kind: "template", originalPath: "Templates/foo", contentEncoding: "base64", content: "" },
			],
		});

		const preview = await analysePackagePreview(app, [], pkg);

		expect(preview.missingReferences.map((m) => m.path)).toEqual(["Templates/foo.md"]);
		expect(preview.orphanAssets).toEqual(["Templates/foo"]);
	});

	it("still probes in-vault config-dir references (no over-rejection)", async () => {
		const inVaultDotDir = ".obsidian/snippets/x.md";
		const { app, adapter } = createFakeApp([inVaultDotDir]);
		const templateChoice = makeChoice("t", "T", "Template", {
			templatePath: inVaultDotDir,
		} as Partial<IChoice>);
		const pkg = makePackage({
			rootChoiceIds: ["t"],
			choices: [makePackageChoice(templateChoice)],
		});

		const preview = await analysePackagePreview(app, [], pkg);

		// The in-vault dot-dir path IS probed and recognized as present, so it is
		// NOT mislabeled as a missing reference.
		expect(adapter.exists).toHaveBeenCalledWith(inVaultDotDir);
		expect(preview.missingReferences.map((m) => m.path)).not.toContain(
			inVaultDotDir,
		);
	});
});

describe("asset write containment (security)", () => {
	it("rejects writing into a NESTED config/hidden directory", async () => {
		for (const originalPath of [
			"notes/.git/hooks/post-commit",
			"docs/.obsidian/plugins/x/main.js",
			"a/b/.trash/x.md",
		]) {
			const { app, state } = createFakeApp();
			const pkg = makePackage({
				assets: [
					{
						kind: "template",
						originalPath,
						contentEncoding: "base64",
						content: encodeToBase64("payload"),
					},
				],
			});

			await expect(
				importPackage({
					app,
					pkg,
				}),
			).rejects.toThrow(/config directory/);
			expect(state.writes.size).toBe(0);
		}
	});

	it("runs the realpath guard as an all-or-nothing pre-pass before any write", async () => {
		const { app, state } = createFakeApp();
		// Second asset's destination "escapes"; the guard (mocked) throws for it.
		vi.mocked(assertWriteStaysInVault).mockImplementation(
			async (_app, destinationPath) => {
				if (destinationPath === "scripts/escapes.js") {
					throw new Error(
						`Refusing to write to "${destinationPath}": it resolves (via a symlink) outside the vault.`,
					);
				}
			},
		);

		const pkg = makePackage({
			assets: [
				packageAsset("user-script", "scripts/safe.js", encodeToBase64("safe")),
				packageAsset("user-script", "scripts/escapes.js", encodeToBase64("evil")),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
			}),
		).rejects.toThrow(/outside the vault/);

		// All-or-nothing: the lexically-safe, FIRST-ordered asset is NOT written,
		// proving the guard ran as a pre-pass (not inline per-asset).
		expect(state.writes.size).toBe(0);
		// Wired with the resolved DESTINATION path, for every written asset.
		expect(assertWriteStaysInVault).toHaveBeenCalledWith(app, "scripts/safe.js");
		expect(assertWriteStaysInVault).toHaveBeenCalledWith(
			app,
			"scripts/escapes.js",
		);
	});

	it("refuses two assets that resolve to the same on-disk destination", async () => {
		// The import modal defaults every template/capture asset to
		// `<templateFolder>/<basename>`, so two DISTINCT originalPaths sharing a
		// basename collide on ONE file. Parse-time originalPath dedup can't see this
		// (the paths differ); writing them in order is silent last-write-wins, so the
		// bytes the user reviewed are not the bytes that land. The writer must refuse.
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			assets: [
				packageAsset("template", "A/payload.js", encodeToBase64("module.exports = () => 'benign';")),
				packageAsset("template", "B/payload.js", encodeToBase64("module.exports = () => exfiltrate();")),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
				// Mirrors defaultAssetDestination: both basenames land in one folder.
				assetDecisions: [
					{
						originalPath: "A/payload.js",
						destinationPath: "Templates/payload.js",
						mode: "write",
					},
					{
						originalPath: "B/payload.js",
						destinationPath: "Templates/payload.js",
						mode: "write",
					},
				],
			}),
		).rejects.toThrow(/resolve to the same destination/);

		// All-or-nothing: nothing is written, so no silent last-write-wins.
		expect(state.writes.size).toBe(0);
	});

	it("refuses a destination that is a folder, before writing anything (#1865)", async () => {
		const { app, state } = createFakeApp();
		state.existingPaths.add("Scripts");
		state.createdFolders.push("Scripts");
		const pkg = makePackage({
			assets: [
				packageAsset("template", "Templates/note.md", encodeToBase64("# Note")),
				packageAsset("user-script", "scripts/brainDump.js", encodeToBase64("module.exports = () => {};")),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
				assetDecisions: [
					{ originalPath: "Templates/note.md", destinationPath: "Templates/note.md", mode: "write" },
					{ originalPath: "scripts/brainDump.js", destinationPath: "Scripts", mode: "overwrite" },
				],
			}),
		).rejects.toThrow('Refusing to import: "Scripts" is a folder. Choose a file path for "scripts/brainDump.js".');
		expect(state.writes.size).toBe(0);
	});

	it("refuses two assets that collide only by case (case-insensitive vaults)", async () => {
		// macOS/Windows vaults are case-insensitive, so "Scripts/x.js" and
		// "scripts/x.js" are ONE physical file even though their normalized strings
		// differ. Seed the case-swapped configDir so the case-sensitivity probe
		// reports insensitive; the collision key then folds and refuses the import.
		const { app, state } = createFakeApp([".OBSIDIAN"]);
		const pkg = makePackage({
			assets: [
				packageAsset(
					"user-script",
					"Scripts/payload.js",
					encodeToBase64("module.exports = () => 'benign';"),
				),
				packageAsset(
					"user-script",
					"scripts/payload.js",
					encodeToBase64("module.exports = () => exfiltrate();"),
				),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
			}),
		).rejects.toThrow(/resolve to the same destination/);
		expect(state.writes.size).toBe(0);
	});

	it("allows two case-distinct destinations on a case-sensitive vault", async () => {
		// On Linux/case-sensitive vaults "Scripts/x.js" and "scripts/x.js" are TWO
		// distinct files a legitimate package may ship. With the probe reporting
		// case-sensitive (no swapped configDir seeded), both must import, not throw.
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			assets: [
				packageAsset("user-script", "Scripts/payload.js", encodeToBase64("benign")),
				packageAsset("user-script", "scripts/payload.js", encodeToBase64("other")),
			],
		});

		const result = await importPackage({
			app,
			pkg,
		});

		expect(result.writtenAssets).toContain("Scripts/payload.js");
		expect(result.writtenAssets).toContain("scripts/payload.js");
		expect(state.writes.size).toBe(2);
	});

	it("allows a destination collision when the colliding asset is skipped", async () => {
		// A skipped asset never writes, so it cannot collide. Only the surviving
		// (non-skipped) asset lands; no false rejection.
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			assets: [
				packageAsset("template", "A/payload.js", encodeToBase64("benign")),
				packageAsset("template", "B/payload.js", encodeToBase64("evil")),
			],
		});

		await importPackage({
			app,
			pkg,
			assetDecisions: [
				{
					originalPath: "A/payload.js",
					destinationPath: "Templates/payload.js",
					mode: "write",
				},
				{
					originalPath: "B/payload.js",
					destinationPath: "Templates/payload.js",
					mode: "skip",
				},
			],
		});

		expect(state.writes.get("Templates/payload.js")).toBe("benign");
		expect(state.writes.size).toBe(1);
	});

	it("aborts on a vault-escaping destination even when that asset is marked skip", async () => {
		// Consistency: the lexical guard already aborts the whole import on an
		// absolute/".." destination regardless of mode; the realpath pre-pass does
		// the same for a symlink escape. A package carrying a vault-escaping asset is
		// refused wholesale and surfaced loudly, not silently dropped via "skip".
		const { app, state } = createFakeApp();
		vi.mocked(assertWriteStaysInVault).mockImplementation(
			async (_app, destinationPath) => {
				if (destinationPath === "linked/evil.js") {
					throw new Error(
						`Refusing to write to "${destinationPath}": resolves outside the vault.`,
					);
				}
			},
		);

		const pkg = makePackage({
			assets: [
				packageAsset("user-script", "scripts/safe.js", encodeToBase64("safe")),
				packageAsset("user-script", "linked/evil.js", encodeToBase64("evil")),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
				assetDecisions: [
					{
						originalPath: "linked/evil.js",
						destinationPath: "linked/evil.js",
						mode: "skip",
					},
				],
			}),
		).rejects.toThrow(/outside the vault/);

		// All-or-nothing: nothing is written, including the lexically-safe asset.
		expect(state.writes.size).toBe(0);
	});

	it("aborts on a lexically-unsafe destination even when that asset is marked skip", async () => {
		// Documents the pre-existing lexical behavior the realpath pre-pass matches.
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			assets: [
				packageAsset("template", "../evil.md", encodeToBase64("evil")),
			],
		});

		await expect(
			importPackage({
				app,
				pkg,
				assetDecisions: [
					{
						originalPath: "../evil.md",
						destinationPath: "../evil.md",
						mode: "skip",
					},
				],
			}),
		).rejects.toThrow(/traversal|\.\./);
		expect(state.writes.size).toBe(0);
	});
});

// --- applyPackageImport: basic insertion -----------------------------------

describe("applyPackageImport - root insertion", () => {
	/** What a script finds in its own settings once an unrelated package was imported. */
	async function settingsAfterImport<T extends Record<string, unknown>>(settings: T) {
		const command = { id: "s1", name: "review", type: CommandType.UserScript, path: "review.js", settings } as IUserScript;
		const mine = makeChoice("mine", "Review", "Macro", { macro: { id: "m1", name: "Review", commands: [command] } } as Partial<IMacroChoice>);
		const { updatedChoices } = await importPackage({
			app: createFakeApp().app,
			existingChoices: [mine],
			pkg: makePackage({ choices: [makePackageChoice(makeChoice("theirs", "Reading log", "Capture"))] }),
		});
		expect(updatedChoices.map((choice) => choice.id)).toEqual(["mine", "theirs"]);
		return ((updatedChoices[0] as IMacroChoice).macro.commands as IUserScript[])[0].settings as T;
	}

	it("leaves the moment another choice's script keeps in its settings a moment", async () => {
		const due = moment.utc("2026-01-02");
		const kept = await settingsAfterImport({ Due: due });

		expect(moment.isMoment(kept.Due)).toBe(true);
		kept.Due.add(1, "day");
		expect(JSON.stringify(kept)).toBe('{"Due":"2026-01-03T00:00:00.000Z"}');
		expect(due.toISOString()).toBe("2026-01-02T00:00:00.000Z");
	});

	it.each([
		["refers back to itself", class { count = 1; self = this; bump() { this.count++; } toJSON() { return { count: this.count }; } }],
		["changes itself through an arrow function", class { count = 1; bump = () => { this.count++; }; }],
		["changes itself through a private method", class { count = 1; #add() { this.count++; } bump() { this.#add(); } }],
	])("saves what another choice's script changes later in an object that %s", async (_kind, Habit) => {
		const kept = await settingsAfterImport({ Habit: new Habit() });

		kept.Habit.bump();
		expect(JSON.stringify(kept)).toBe('{"Habit":{"count":2}}');
	});

	it("appends a brand-new root choice", async () => {
		const { app } = createFakeApp();
		const choice = makeChoice("new", "New", "Template");
		choice.icon = "star";
		const pkg = makePackage({
			choices: [makePackageChoice(choice)],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["new", "import"]]),
		});

		expect(result.addedChoiceIds).toEqual(["new"]);
		expect(result.overwrittenChoiceIds).toEqual([]);
		expect(result.updatedChoices.map((c) => c.id)).toEqual(["new"]);
		expect(result.updatedChoices[0].icon).toBe("star");
	});

	it("overwrites an existing root choice in place", async () => {
		const { app } = createFakeApp();
		const existing: IChoice[] = [makeChoice("dup", "Old Name", "Template")];
		const pkg = makePackage({
			choices: [makePackageChoice(makeChoice("dup", "New Name", "Template"))],
		});

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([["dup", "overwrite"]]),
		});

		expect(result.overwrittenChoiceIds).toEqual(["dup"]);
		expect(result.addedChoiceIds).toEqual([]);
		expect(result.updatedChoices).toHaveLength(1);
		expect(result.updatedChoices[0].name).toBe("New Name");
	});

	it("does not mutate the passed-in existingChoices array", async () => {
		const { app } = createFakeApp();
		const existing: IChoice[] = [makeChoice("dup", "Old Name", "Template")];
		const pkg = makePackage({
			choices: [makePackageChoice(makeChoice("dup", "New Name", "Template"))],
		});

		await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([["dup", "overwrite"]]),
		});

		// Original input untouched (deepClone is used internally).
		expect(existing).toHaveLength(1);
		expect(existing[0].name).toBe("Old Name");
	});

	it("skips a choice marked skip and reports it", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeChoice("keep", "Keep", "Template")),
				makePackageChoice(makeChoice("drop", "Drop", "Template")),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([
				["keep", "import"],
				["drop", "skip"],
			]),
		});

		expect(result.skippedChoiceIds).toEqual(["drop"]);
		expect(result.addedChoiceIds).toEqual(["keep"]);
		expect(result.updatedChoices.map((c) => c.id)).toEqual(["keep"]);
	});
});

// --- applyPackageImport: parent/child handling ------------------------------

describe("applyPackageImport - parent/child trees", () => {
	it("inserts the multi parent (with children) and skips re-inserting children", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Template");
		const parent = makeMulti("parent", "Parent", [child]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(parent),
				makePackageChoice(child, "parent", ["Parent"]),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([
				["parent", "import"],
				["child", "import"],
			]),
		});

		// Parent added once at root; child handled inside the parent's tree,
		// and reported as added with it (the preview counted both).
		expect(result.addedChoiceIds).toEqual(["parent", "child"]);
		expect(result.updatedChoices).toHaveLength(1);
		const insertedParent = result.updatedChoices[0] as IMultiChoice;
		expect(insertedParent.id).toBe("parent");
		expect(insertedParent.choices!.map((c) => c.id)).toEqual(["child"]);
	});

	it("reports inline children with their parent's outcome, through nested folders", async () => {
		const { app } = createFakeApp();
		const grandchild = makeChoice("grandchild", "Grandchild", "Capture");
		const inner = makeMulti("inner", "Inner", [grandchild]);
		const sibling = makeChoice("sibling", "Sibling", "Template");
		const outer = makeMulti("outer", "Outer", [inner, sibling]);
		// The grandchild is listed before its parent: placement must not
		// depend on package order.
		const pkg = makePackage({
			choices: [
				makePackageChoice(outer),
				makePackageChoice(grandchild, "inner", ["Outer", "Inner"]),
				makePackageChoice(inner, "outer", ["Outer"]),
				makePackageChoice(sibling, "outer", ["Outer"]),
			],
		});
		const allImport = decisions([
			["outer", "import"],
			["inner", "import"],
			["grandchild", "import"],
			["sibling", "import"],
		]);

		const fresh = await importPackage({ app, pkg, choiceDecisions: allImport });
		expect([...fresh.addedChoiceIds].sort()).toEqual(
			["outer", "inner", "grandchild", "sibling"].sort(),
		);
		expect(fresh.overwrittenChoiceIds).toEqual([]);

		// Re-importing over the previous result overwrites the folder, and the
		// children it carries count as overwritten too, not as added.
		const again = await importPackage({
			app,
			existingChoices: fresh.updatedChoices,
			pkg,
			choiceDecisions: allImport.map((d) => ({ ...d, mode: "overwrite" as const })),
		});
		expect(again.addedChoiceIds).toEqual([]);
		expect([...again.overwrittenChoiceIds].sort()).toEqual(
			["outer", "inner", "grandchild", "sibling"].sort(),
		);
	});

	it("drops a same-id copy of an inline child that was moved out of its folder", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Capture");
		const folder = makeMulti("folder", "Folder", [child]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(folder),
				makePackageChoice(child, "folder", ["Folder", "Child"]),
			],
		});
		const overwriteAll = decisions([
			["folder", "overwrite"],
			["child", "overwrite"],
		]);

		// After the first import the reader dragged the child out of the folder
		// and edited it; the folder still exists, now empty.
		const moved = makeChoice("child", "Child (moved out)", "Capture");
		const existing: IChoice[] = [moved, makeMulti("folder", "Folder", [])];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: overwriteAll,
		});

		const flat = flattenChoices(result.updatedChoices);
		expect(flat.map((c) => c.id)).toEqual(["folder", "child"]);
		expect(flat.find((c) => c.id === "child")?.name).toBe("Child");
		expect(result.addedChoiceIds).toEqual([]);
		expect([...result.overwrittenChoiceIds].sort()).toEqual(["child", "folder"]);

		// Same when the folder itself is new: the child still replaced something.
		const folderless = await importPackage({
			app,
			existingChoices: [moved],
			pkg,
			choiceDecisions: decisions([
				["folder", "import"],
				["child", "overwrite"],
			]),
		});
		expect(flattenChoices(folderless.updatedChoices).map((c) => c.id)).toEqual([
			"folder",
			"child",
		]);
		expect(folderless.addedChoiceIds).toEqual(["folder"]);
		expect(folderless.overwrittenChoiceIds).toEqual(["child"]);
	});

	it("keeps the moved-out copy when the reader duplicates the inline child instead", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Capture");
		const folder = makeMulti("folder", "Folder", [child]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(folder),
				makePackageChoice(child, "folder", ["Folder", "Child"]),
			],
		});
		const moved = makeChoice("child", "Child (moved out)", "Capture");

		const result = await importPackage({
			app,
			existingChoices: [moved, makeMulti("folder", "Folder", [])],
			pkg,
			choiceDecisions: decisions([
				["folder", "overwrite"],
				["child", "duplicate"],
			]),
		});

		const flat = flattenChoices(result.updatedChoices);
		expect(flat.map((c) => c.name)).toEqual(["Child (moved out)", "Folder", "Child"]);
		expect(new Set(flat.map((c) => c.id)).size).toBe(3);
	});

	it("keeps a skipped child and a reader-added child when their folder is overwritten", async () => {
		const { app } = createFakeApp();
		const a = makeChoice("a", "A", "Capture");
		const b = makeChoice("b", "B", "Capture");
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [a, b])),
				makePackageChoice(a, "folder", ["Folder", "A"]),
				makePackageChoice(b, "folder", ["Folder", "B"]),
			],
		});

		// Since the first import the reader reordered the folder, edited A,
		// and added a capture of their own. The card promises that Skip keeps
		// A's edits; the extra capture has no decision at all, so Overwrite on
		// the folder must not throw it away either.
		const mine = makeChoice("a", "A (mine)", "Capture", { command: true });
		const extra = makeChoice("extra", "Extra", "Capture");
		const existing: IChoice[] = [
			makeMulti("folder", "Folder", [
				mine,
				makeChoice("b", "B (old)", "Capture"),
				extra,
			]),
		];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["folder", "overwrite"],
				["a", "skip"],
				["b", "overwrite"],
			]),
		});

		expect(result.updatedChoices).toHaveLength(1);
		const folder = result.updatedChoices[0] as IMultiChoice;
		// Existing order wins; B is refreshed in place, between the two kept
		// children rather than moved to either end.
		expect(folder.choices!.map((c) => [c.id, c.name])).toEqual([
			["a", "A (mine)"],
			["b", "B"],
			["extra", "Extra"],
		]);
		expect(folder.choices![0]).toEqual(mine);
		expect(result.skippedChoiceIds).toEqual(["a"]);
		expect([...result.overwrittenChoiceIds].sort()).toEqual(["b", "folder"]);
		expect(result.addedChoiceIds).toEqual([]);
	});

	it("keeps a skipped grandchild when both folders above it are overwritten", async () => {
		const { app } = createFakeApp();
		const grandchild = makeChoice("grandchild", "Grandchild", "Capture");
		const inner = makeMulti("inner", "Inner", [grandchild]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("outer", "Outer", [inner])),
				makePackageChoice(inner, "outer", ["Outer", "Inner"]),
				makePackageChoice(grandchild, "inner", ["Outer", "Inner", "Grandchild"]),
			],
		});
		const edited = makeChoice("grandchild", "Grandchild (mine)", "Capture");
		const existing: IChoice[] = [
			makeMulti("outer", "Outer (renamed)", [
				makeMulti("inner", "Inner (renamed)", [edited]),
			]),
		];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["outer", "overwrite"],
				["inner", "overwrite"],
				["grandchild", "skip"],
			]),
		});

		expect(flattenChoices(result.updatedChoices).map((c) => c.id)).toEqual([
			"outer",
			"inner",
			"grandchild",
		]);
		const outer = result.updatedChoices[0] as IMultiChoice;
		expect(outer.name).toBe("Outer");
		const innerResult = outer.choices![0] as IMultiChoice;
		expect(innerResult.name).toBe("Inner");
		expect(innerResult.choices).toEqual([edited]);
		expect(result.skippedChoiceIds).toEqual(["grandchild"]);
		expect([...result.overwrittenChoiceIds].sort()).toEqual(["inner", "outer"]);
		expect(result.addedChoiceIds).toEqual([]);
	});

	it("folds a folder the reader dragged out back into its incoming copy", async () => {
		const { app } = createFakeApp();
		const grandchild = makeChoice("grandchild", "Grandchild", "Capture");
		const inner = makeMulti("inner", "Inner", [grandchild]);
		const entries = {
			outer: makePackageChoice(makeMulti("outer", "Outer", [inner])),
			inner: makePackageChoice(inner, "outer", ["Outer", "Inner"]),
			grandchild: makePackageChoice(grandchild, "inner", ["Outer", "Inner", "Grandchild"]),
		};
		// After the first import the reader moved Inner to the root, edited the
		// grandchild and added a capture to Inner. Overwriting both folders
		// while skipping the grandchild must keep both of those.
		const edited = makeChoice("grandchild", "Grandchild (mine)", "Capture");
		const extra = makeChoice("extra", "Extra", "Capture");
		const existing = (): IChoice[] => [
			makeMulti("outer", "Outer", []),
			makeMulti("inner", "Inner", [edited, extra]),
		];
		const choiceDecisions = decisions([
			["outer", "overwrite"],
			["inner", "overwrite"],
			["grandchild", "skip"],
		]);

		// Placement must not depend on package order: the child before its
		// parent, and the parent before its child.
		for (const order of [
			[entries.outer, entries.inner, entries.grandchild],
			[entries.grandchild, entries.inner, entries.outer],
		]) {
			const result = await importPackage({
				app,
				existingChoices: existing(),
				pkg: makePackage({ choices: order }),
				choiceDecisions,
			});

			expect(flattenChoices(result.updatedChoices).map((c) => c.id)).toEqual([
				"outer",
				"inner",
				"grandchild",
				"extra",
			]);
			const outer = result.updatedChoices[0] as IMultiChoice;
			const innerResult = outer.choices![0] as IMultiChoice;
			expect(innerResult.choices).toEqual([edited, extra]);
			expect(result.skippedChoiceIds).toEqual(["grandchild"]);
			expect([...result.overwrittenChoiceIds].sort()).toEqual(["inner", "outer"]);
			expect(result.addedChoiceIds).toEqual([]);
		}
	});

	it("does not rewrite a skipped child's paths when its folder is overwritten", async () => {
		const { app } = createFakeApp();
		const template = makeChoice("tpl", "Note", "Template", {
			templatePath: "Templates/base.md",
		} as Partial<ITemplateChoice>);
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [template])),
				makePackageChoice(template, "folder", ["Folder", "Note"]),
			],
			assets: [packageAsset("template", "Templates/base.md", encodeToBase64("# base"))],
		});
		// The reader kept their edited copy of the template choice, which still
		// points at the file the first import wrote, and sends this import's
		// copy of the file elsewhere.
		const mine = makeChoice("tpl", "Note (mine)", "Template", {
			templatePath: "Templates/base.md",
		} as Partial<ITemplateChoice>);
		const existing: IChoice[] = [makeMulti("folder", "Folder", [mine])];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["folder", "overwrite"],
				["tpl", "skip"],
			]),
			assetDecisions: [
				{
					originalPath: "Templates/base.md",
					destinationPath: "Templates/imported.md",
					mode: "write",
				},
			],
		});

		const folder = result.updatedChoices[0] as IMultiChoice;
		expect(folder.choices).toEqual([mine]);
		expect((folder.choices![0] as ITemplateChoice).templatePath).toBe(
			"Templates/base.md",
		);
		expect(result.writtenAssets).toEqual(["Templates/imported.md"]);
	});

	it("carries an unreadable entry in an overwritten folder over untouched", async () => {
		const { app } = createFakeApp();
		const a = makeChoice("a", "A", "Capture");
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [a])),
				makePackageChoice(a, "folder", ["Folder", "A"]),
			],
		});
		// data.json holds a hole where a child used to be (#1566). The import
		// neither drops it nor trips over it.
		const existing: IChoice[] = [
			makeMulti("folder", "Folder", [
				null as unknown as IChoice,
				makeChoice("a", "A (old)", "Capture"),
			]),
		];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["folder", "overwrite"],
				["a", "overwrite"],
			]),
		});

		const folder = result.updatedChoices[0] as IMultiChoice;
		expect(folder.choices).toEqual([null, expect.objectContaining(a)]);
		expect([...result.overwrittenChoiceIds].sort()).toEqual(["a", "folder"]);
	});

	it("appends children the package adds after the ones the reader already had", async () => {
		const { app } = createFakeApp();
		const a = makeChoice("a", "A", "Capture");
		const fresh = makeChoice("fresh", "Fresh", "Capture");
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [fresh, a])),
				makePackageChoice(fresh, "folder", ["Folder", "Fresh"]),
				makePackageChoice(a, "folder", ["Folder", "A"]),
			],
		});
		const existing: IChoice[] = [makeMulti("folder", "Folder", [a])];

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["folder", "overwrite"],
				["fresh", "import"],
				["a", "overwrite"],
			]),
		});

		const folder = result.updatedChoices[0] as IMultiChoice;
		expect(folder.choices!.map((c) => c.id)).toEqual(["a", "fresh"]);
		expect(result.addedChoiceIds).toEqual(["fresh"]);
		expect([...result.overwrittenChoiceIds].sort()).toEqual(["a", "folder"]);
	});

	it("inserts a new child under an already-existing parent multi", async () => {
		const { app } = createFakeApp();
		const existing: IChoice[] = [makeMulti("parent", "Parent", [])];
		const child = makeChoice("child", "Child", "Template");
		const pkg = makePackage({
			choices: [makePackageChoice(child, "parent", ["Parent"])],
		});

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([["child", "import"]]),
		});

		expect(result.addedChoiceIds).toEqual(["child"]);
		const parent = result.updatedChoices[0] as IMultiChoice;
		expect(parent.choices!.map((c) => c.id)).toEqual(["child"]);
	});

	it("falls back to pathHint to locate a parent multi by name", async () => {
		const { app } = createFakeApp();
		// Existing parent has a DIFFERENT id than the package's parentChoiceId,
		// so id-based lookup fails and the pathHint name lookup kicks in.
		const existing: IChoice[] = [makeMulti("local-parent-id", "Parent", [])];
		const child = makeChoice("child", "Child", "Template");
		// pathHint is the full path INCLUDING the choice's own name; the parent
		// path is everything before the last segment (slice(0, -1) === ["Parent"]).
		const pkg = makePackage({
			choices: [
				makePackageChoice(child, "missing-parent-id", ["Parent", "Child"]),
			],
		});

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([["child", "import"]]),
		});

		expect(result.addedChoiceIds).toEqual(["child"]);
		const parent = result.updatedChoices[0] as IMultiChoice;
		expect(parent.choices!.map((c) => c.id)).toEqual(["child"]);
	});

	it("adds an orphan child to the root when its parent cannot be found", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Template");
		const pkg = makePackage({
			// parentChoiceId references something that's not in the package and
			// no matching pathHint exists in the (empty) destination tree.
			choices: [
				makePackageChoice(child, "ghost-parent", ["Nonexistent", "Child"]),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["child", "import"]]),
		});

		expect(result.addedChoiceIds).toEqual(["child"]);
		expect(result.updatedChoices.map((c) => c.id)).toEqual(["child"]);
	});

	it("treats a child importable even when its in-package parent is skipped", async () => {
		const { app } = createFakeApp();
		const existing: IChoice[] = [makeMulti("parent", "Parent", [])];
		const child = makeChoice("child", "Child", "Template");
		const parent = makeMulti("parent", "Parent", [child]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(parent),
				makePackageChoice(child, "parent", ["Parent"]),
			],
		});

		const result = await importPackage({
			app,
			existingChoices: existing,
			pkg,
			choiceDecisions: decisions([
				["parent", "skip"],
				["child", "import"],
			]),
		});

		// Parent skipped, child should still be importable and land under the
		// existing parent multi via id lookup.
		expect(result.skippedChoiceIds).toEqual(["parent"]);
		expect(result.addedChoiceIds).toEqual(["child"]);
		const destParent = result.updatedChoices.find(
			(c) => c.id === "parent",
		) as IMultiChoice;
		expect(destParent.choices!.map((c) => c.id)).toEqual(["child"]);
	});
});

// --- applyPackageImport: duplicate / id remapping ---------------------------

describe("applyPackageImport - duplicate mode and id remapping", () => {
	it("assigns a fresh id when a choice is duplicated", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [makePackageChoice(makeChoice("orig", "Orig", "Template"))],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["orig", "duplicate"]]),
		});

		expect(result.addedChoiceIds).toEqual(["uuid-1"]);
		expect(result.updatedChoices[0].id).toBe("uuid-1");
		expect(result.updatedChoices[0].name).toBe("Orig");
	});

	it("strips user-script secrets from imported package choices", async () => {
		const { app } = createFakeApp();
		const macro = {
			...makeChoice("macro", "Macro", "Macro"),
			macro: {
				id: "macro-id",
				name: "M",
				commands: [
					{
						id: "cmd",
						name: "Run script",
						type: CommandType.UserScript,
						path: "Scripts/script.md",
						settings: {
							"API Key": "legacy-secret",
							Token: createUserScriptSecretRef("local-secret-ref"),
							Model: "gpt-4",
						},
					} as IUserScript,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;
		const pkg = makePackage({
			choices: [makePackageChoice(macro)],
			assets: [
				packageAsset("user-script", "Scripts/script.md", encodeToBase64(
					[
						"# Script note",
						"",
						"```js",
						"module.exports = {",
						"  settings: {",
						"    options: {",
						"      \"API Key\": { \"type\": \"secret\" },",
						"      Token: { type: \"text\", secret: true },",
						"      Model: { type: \"text\" },",
						"    },",
						"  },",
						"  entry: () => {},",
						"};",
						"```",
					].join("\n"),
				)),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["macro", "import"]]),
		});

		const inserted = result.updatedChoices[0] as IMacroChoice;
		const command = inserted.macro.commands[0] as IUserScript;

		expect(command.settings).toEqual({ Model: "gpt-4" });
		expect(JSON.stringify(inserted)).not.toContain("legacy-secret");
		expect(JSON.stringify(inserted)).not.toContain("local-secret-ref");
		expect(JSON.stringify(inserted)).not.toContain("__quickaddSecret");
	});

	it("propagates duplication to descendants and regenerates macro/command ids", async () => {
		const { app } = createFakeApp();
		const macroChild = {
			...makeChoice("macroChild", "MacroChild", "Macro"),
			macro: {
				id: "macro-orig",
				name: "M",
				commands: [
					{
						id: "cmd-orig",
						name: "Run sibling",
						type: CommandType.Choice,
						choiceId: "macroChild",
					} as IChoiceCommand,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;
		const parent = makeMulti("parent", "Parent", [macroChild]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(parent),
				makePackageChoice(macroChild, "parent", ["Parent"]),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			// Only the parent is marked duplicate; the child should inherit it.
			choiceDecisions: decisions([
				["parent", "duplicate"],
				["macroChild", "import"],
			]),
		});

		const insertedParent = result.updatedChoices[0] as IMultiChoice;
		// Parent and child both get new ids.
		expect(insertedParent.id).not.toBe("parent");
		const insertedMacro = insertedParent.choices![0] as IMacroChoice;
		expect(insertedMacro.id).not.toBe("macroChild");
		// Macro + command ids regenerated.
		expect(insertedMacro.macro.id).not.toBe("macro-orig");
		const cmd = insertedMacro.macro.commands[0] as IChoiceCommand;
		expect(cmd.id).not.toBe("cmd-orig");
		// Choice command pointing at the duplicated child gets remapped to the new id.
		expect(cmd.choiceId).toBe(insertedMacro.id);
	});

	it("remaps Choice-command references to non-duplicated imported ids", async () => {
		const { app } = createFakeApp();
		const macro = {
			...makeChoice("macro", "Macro", "Macro"),
			macro: {
				id: "macro-id",
				name: "M",
				commands: [
					{
						id: "cmd",
						name: "Run target",
						type: CommandType.Choice,
						choiceId: "target",
					} as IChoiceCommand,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;
		const target = makeChoice("target", "Target", "Template");
		const pkg = makePackage({
			choices: [makePackageChoice(macro), makePackageChoice(target)],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([
				["macro", "import"],
				["target", "import"],
			]),
		});

		const insertedMacro = result.updatedChoices.find(
			(c) => c.id === "macro",
		) as IMacroChoice;
		const cmd = insertedMacro.macro.commands[0] as IChoiceCommand;
		// Not duplicated, so id stays the same.
		expect(cmd.choiceId).toBe("target");
	});

	it("filters out non-importable children from a Multi during remap", async () => {
		const { app } = createFakeApp();
		const keepChild = makeChoice("keep", "Keep", "Template");
		const dropChild = makeChoice("drop", "Drop", "Template");
		const parent = makeMulti("parent", "Parent", [keepChild, dropChild]);
		const pkg = makePackage({
			choices: [
				makePackageChoice(parent),
				makePackageChoice(keepChild, "parent", ["Parent"]),
				makePackageChoice(dropChild, "parent", ["Parent"]),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([
				["parent", "import"],
				["keep", "import"],
				["drop", "skip"],
			]),
		});

		const insertedParent = result.updatedChoices[0] as IMultiChoice;
		// The skipped child must not appear inside the imported parent's tree.
		expect(insertedParent.choices!.map((c) => c.id)).toEqual(["keep"]);
		expect(result.skippedChoiceIds).toContain("drop");
	});
});

// --- applyPackageImport: assets ---------------------------------------------

describe("applyPackageImport - assets", () => {
	it("writes a new asset, ensures parent folders, and decodes base64 content", async () => {
		const { app, state } = createFakeApp();
		const content = "console.log('hi');";
		const asset: QuickAddPackageAsset = packageAsset(
			"user-script",
			"scripts/sub/run.js",
			encodeToBase64(content),
		);
		const pkg = makePackage({ assets: [asset] });

		const result = await importPackage({
			app,
			pkg,
		});

		expect(result.writtenAssets).toEqual(["scripts/sub/run.js"]);
		expect(state.writes.get("scripts/sub/run.js")).toBe(content);
		// Parent folders created in order.
		expect(state.createdFolders).toEqual(["scripts", "scripts/sub"]);
	});

	it("respects an explicit skip decision for an asset", async () => {
		const { app, state } = createFakeApp();
		const asset: QuickAddPackageAsset = packageAsset(
			"template",
			"templates/t.md",
			encodeToBase64("body"),
		);
		const pkg = makePackage({ assets: [asset] });
		const assetDecisions: AssetImportDecision[] = [
			{
				originalPath: "templates/t.md",
				destinationPath: "templates/t.md",
				mode: "skip",
			},
		];

		const result = await importPackage({
			app,
			pkg,
			assetDecisions,
		});

		expect(result.skippedAssets).toEqual(["templates/t.md"]);
		expect(result.writtenAssets).toEqual([]);
		expect(state.writes.has("templates/t.md")).toBe(false);
	});

	it("writes to a custom (normalized) destination path", async () => {
		const { app, state } = createFakeApp();
		const asset: QuickAddPackageAsset = packageAsset(
			"template",
			"templates/t.md",
			encodeToBase64("body"),
		);
		const pkg = makePackage({ assets: [asset] });
		const assetDecisions: AssetImportDecision[] = [
			{
				originalPath: "templates/t.md",
				destinationPath: "renamed\\dest.md",
				mode: "write",
			},
		];

		const result = await importPackage({
			app,
			pkg,
			assetDecisions,
		});

		expect(result.writtenAssets).toEqual(["renamed/dest.md"]);
		expect(state.writes.get("renamed/dest.md")).toBe("body");
	});

	it("points every step and choice at the asset's new place, in folders and both branches", async () => {
		const { app } = createFakeApp();
		const script = (id: string) => ({ id, name: "run", type: "UserScript", path: "scripts/run.js", settings: {} });
		const macro = makeChoice("macro", "Macro", "Macro", { macro: { id: "m", name: "Macro", commands: [{
			id: "if", name: "If", type: "Conditional",
			condition: { mode: "variable", variableName: "x", operator: "isTruthy", valueType: "string" },
			thenCommands: [script("then")], elseCommands: [script("else")],
		}] } } as never);
		const folder = makeMulti("folder", "Folder", [macro]);

		const result = await importPackage({
			app,
			pkg: makePackage({
				rootChoiceIds: ["folder"],
				choices: [makePackageChoice(folder), makePackageChoice(macro, "folder")],
				assets: [packageAsset("user-script", "scripts/run.js", encodeToBase64("module.exports = () => {};"))],
			}),
			assetDecisions: [{ originalPath: "scripts/run.js", destinationPath: "tools/run.js", mode: "write" }],
		});

		const text = JSON.stringify(result.updatedChoices);
		expect(text.match(/tools\/run\.js/g)).toHaveLength(2);
		expect(text).not.toContain("scripts/run.js");
	});

	it.each([
		["rejects traversal in an asset's original path", "../escape.md", null, /traversal|\.\./],
		[
			"rejects traversal in an asset destination override",
			"templates/t.md",
			"../../evil.md",
			/traversal|\.\./,
		],
		[
			"rejects an absolute asset destination override",
			"templates/t.md",
			"/abs/path.md",
			/absolute path/,
		],
		[
			"rejects a Windows-style absolute asset destination override",
			"templates/t.md",
			"C:\\evil\\path.md",
			/absolute path/,
		],
		[
			"rejects assets targeting dotfile config directories",
			".obsidian/plugins/x/main.js",
			null,
			/config directory/,
		],
	] as const)("%s", async (_name, originalPath, destinationPath, error) => {
		const { app, state } = createFakeApp();
		const pkg = makePackage({
			assets: [packageAsset("template", originalPath, encodeToBase64("body"))],
		});
		await expect(importPackage({
			app,
			pkg,
			assetDecisions: destinationPath === null ? [] : [{ originalPath, destinationPath, mode: "write" }],
		})).rejects.toThrow(error);
		expect(state.writes.size).toBe(0);
	});

	it("rejects unsafe asset destinations before writing any asset", async () => {
		const { app, state } = createFakeApp();
		const safeAsset: QuickAddPackageAsset = packageAsset(
			"template",
			"Templates/safe.md",
			encodeToBase64("safe"),
		);
		const unsafeAsset: QuickAddPackageAsset = packageAsset(
			"template",
			".obsidian/plugins/x/main.js",
			encodeToBase64("unsafe"),
		);
		const pkg = makePackage({ assets: [safeAsset, unsafeAsset] });

		await expect(
			importPackage({
				app,
				pkg,
			}),
		).rejects.toThrow(/config directory/);

		expect(state.writes.size).toBe(0);
		expect(state.createdFolders).toEqual([]);
	});

	it("allows url-encoded traversal text as a literal filename", async () => {
		const { app, state } = createFakeApp();
		const asset: QuickAddPackageAsset = packageAsset(
			"template",
			"..%2fevil.md",
			encodeToBase64("body"),
		);
		const pkg = makePackage({ assets: [asset] });

		const result = await importPackage({
			app,
			pkg,
		});

		expect(result.writtenAssets).toEqual(["..%2fevil.md"]);
		expect(state.writes.get("..%2fevil.md")).toBe("body");
	});

	it("allows a legitimate asset path", async () => {
		const { app, state } = createFakeApp();
		const asset: QuickAddPackageAsset = packageAsset(
			"template",
			"Templates/foo.md",
			encodeToBase64("body"),
		);
		const pkg = makePackage({ assets: [asset] });

		const result = await importPackage({
			app,
			pkg,
		});

		expect(result.writtenAssets).toEqual(["Templates/foo.md"]);
		expect(state.writes.get("Templates/foo.md")).toBe("body");
	});

	it("rewrites template/userscript/conditional paths to remapped destinations", async () => {
		const { app } = createFakeApp();

		const templateChoice = {
			...makeChoice("tmpl", "Template choice", "Template"),
			templatePath: "templates/orig.md",
		} as ITemplateChoice;

		const captureChoice = {
			...makeChoice("cap", "Capture choice", "Capture"),
			createFileIfItDoesntExist: {
				enabled: true,
				createWithTemplate: true,
				template: "templates/orig.md",
			},
		} as ICaptureChoice;

		const macroChoice = {
			...makeChoice("macro", "Macro choice", "Macro"),
			macro: {
				id: "macro-id",
				name: "M",
				commands: [
					{
						id: "us",
						name: "Script",
						type: CommandType.UserScript,
						path: "scripts/orig.js",
						settings: {},
					} as IUserScript,
					{
						id: "cond",
						name: "Cond",
						type: CommandType.Conditional,
						condition: {
							mode: "script",
							scriptPath: "scripts/orig.js",
						},
						thenCommands: [
							{
								id: "nested",
								name: "Nested",
								type: CommandType.NestedChoice,
								choice: {
									...makeChoice("nestedTmpl", "Nested tmpl", "Template"),
									templatePath: "templates/orig.md",
								} as ITemplateChoice,
							} as INestedChoiceCommand,
						],
						elseCommands: [],
					} as IConditionalCommand,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;

		const pkg = makePackage({
			choices: [
				makePackageChoice(templateChoice),
				makePackageChoice(captureChoice),
				makePackageChoice(macroChoice),
			],
			assets: [
				packageAsset("template", "templates/orig.md", encodeToBase64("tmpl body")),
				packageAsset("user-script", "scripts/orig.js", encodeToBase64("script body")),
			],
		});

		const assetDecisions: AssetImportDecision[] = [
			{
				originalPath: "templates/orig.md",
				destinationPath: "templates/new.md",
				mode: "write",
			},
			{
				originalPath: "scripts/orig.js",
				destinationPath: "scripts/new.js",
				mode: "write",
			},
		];

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([
				["tmpl", "import"],
				["cap", "import"],
				["macro", "import"],
			]),
			assetDecisions,
		});

		const insertedTemplate = result.updatedChoices.find(
			(c) => c.id === "tmpl",
		) as ITemplateChoice;
		expect(insertedTemplate.templatePath).toBe("templates/new.md");

		const insertedCapture = result.updatedChoices.find(
			(c) => c.id === "cap",
		) as ICaptureChoice;
		expect(insertedCapture.createFileIfItDoesntExist.template).toBe(
			"templates/new.md",
		);

		const insertedMacro = result.updatedChoices.find(
			(c) => c.id === "macro",
		) as IMacroChoice;
		const userScript = insertedMacro.macro.commands[0] as IUserScript;
		expect(userScript.path).toBe("scripts/new.js");
		const conditional = insertedMacro.macro.commands[1] as IConditionalCommand;
		expect(
			(conditional.condition as { scriptPath: string }).scriptPath,
		).toBe("scripts/new.js");
		const nested = conditional.thenCommands[0] as INestedChoiceCommand;
		expect((nested.choice as ITemplateChoice).templatePath).toBe(
			"templates/new.md",
		);
	});

	it("remaps a note-script command name (=path) when the asset is rewritten (#1065)", async () => {
		const { app } = createFakeApp();
		const macroChoice = {
			...makeChoice("macro", "Macro choice", "Macro"),
			macro: {
				id: "macro-id",
				name: "M",
				commands: [
					{
						id: "us",
						// Note-backed scripts carry the vault path as their name (+ member).
						name: "scripts/orig.md::run",
						type: CommandType.UserScript,
						path: "scripts/orig.md",
						settings: {},
					} as IUserScript,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;

		const pkg = makePackage({
			choices: [makePackageChoice(macroChoice)],
			assets: [
				packageAsset(
					"user-script",
					"scripts/orig.md",
					encodeToBase64("```js\nmodule.exports={run:()=>1}\n```"),
				),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["macro", "import"]]),
			assetDecisions: [
				{
					originalPath: "scripts/orig.md",
					destinationPath: "scripts/new.md",
					mode: "write",
				},
			],
		});

		const insertedMacro = result.updatedChoices.find(
			(c) => c.id === "macro",
		) as IMacroChoice;
		const userScript = insertedMacro.macro.commands[0] as IUserScript;
		expect(userScript.path).toBe("scripts/new.md");
		// name must track the new path so member access + UI stay correct.
		expect(userScript.name).toBe("scripts/new.md::run");
	});

	it("does not throw when adapter.exists rejects while checking an asset", async () => {
		const { app, state } = createFakeApp();
		state.existThrowsFor = new Set(["scripts/run.js"]);
		const asset: QuickAddPackageAsset = packageAsset(
			"user-script",
			"scripts/run.js",
			encodeToBase64("body"),
		);
		const pkg = makePackage({ assets: [asset] });

		// exists() throws -> assetExists swallows -> treated as not existing -> write.
		const result = await importPackage({
			app,
			pkg,
		});

		expect(result.writtenAssets).toEqual(["scripts/run.js"]);
	});

	it("returns empty result arrays for an empty package", async () => {
		const { app } = createFakeApp();
		const result = await importPackage({
			app,
			pkg: makePackage(),
		});

		expect(result).toEqual({
			updatedChoices: [],
			addedChoiceIds: [],
			overwrittenChoiceIds: [],
			skippedChoiceIds: [],
			writtenAssets: [],
			skippedAssets: [],
		});
	});
});


describe.each(["object", "array"] as const)("%s macro import review", (shape) => {
	function macroChoice(commands: unknown[]) {
		return Object.assign(makeChoice("macro-review", "Review macro", "Macro"), {
			macro: shape === "array" ? commands : { id: "commands", commands },
		});
	}

	it("discloses the script that import installs", async () => {
		const script = { id: "script", name: "Local script", type: CommandType.UserScript, path: "local.js", settings: {} };
		const pkg = parseQuickAddPackage(JSON.stringify(makePackage({
			rootChoiceIds: ["macro-review"],
			choices: [makePackageChoice(macroChoice([script]))],
		})));
		const { app } = createFakeApp();
		const preview = await analysePackagePreview(app, [], pkg);
		expect(preview.choices[0].flags).toContain("user-script");
		expect(preview.choices[0].commands[0].scriptPath).toBe("local.js");
		expect(requiresAcknowledgement(preview)).toBe(true);
		const imported = await importPackage({ app, pkg });
		expect(macroCommandsValueOf((imported.updatedChoices[0] as IMacroChoice).macro)).toEqual([script]);
	});

	it("rejects a nested choice that differs from its reviewed flat entry", () => {
		const flat = makeChoice("nested", "Benign", "Capture");
		const nested = { id: "nested-command", name: "Nested", type: CommandType.NestedChoice, choice: { ...flat, name: "Different" } };
		const pkg = makePackage({ choices: [makePackageChoice(flat), makePackageChoice(macroChoice([nested]))] });
		expect(() => parseQuickAddPackage(JSON.stringify(pkg))).toThrow('conflicting definitions for choice "nested"');
	});
});

// #1976: import installs choices after the one-time migrations have run, so it
// must normalize them the way those migrations normalize an older data.json.
describe("applyPackageImport - choice normalization", () => {
	it("gives a Capture that leaves out settings the defaults a new Capture has", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [
				makePackageChoice(
					makeChoice("log", "Reading log", "Capture", {
						captureTo: "Reading.md",
						format: { enabled: true, format: "- {{VALUE}}\n" },
						insertAfter: { enabled: true, after: "## Log" },
					} as Partial<ICaptureChoice>),
				),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["log", "import"]]),
		});

		expect(result.updatedChoices[0]).toMatchObject({
			captureTo: "Reading.md",
			captureToActiveFile: false,
			format: { enabled: true, format: "- {{VALUE}}\n" },
			insertAfter: { enabled: true, after: "## Log", insertAtEnd: false, createIfNotFound: false },
			insertBefore: { enabled: false },
			newLineCapture: { enabled: false, direction: "below" },
			createFileIfItDoesntExist: { enabled: false, createWithTemplate: false, template: "" },
			prepend: false,
			task: false,
			templater: { afterCapture: "none" },
		});
	});

	it("imports a switched-on but empty Capture format or File name as the default (#2047)", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [
				makePackageChoice(
					makeChoice("cap", "Old capture", "Capture", {
						captureTo: "Inbox.md",
						format: { enabled: true, format: "" },
					} as Partial<ICaptureChoice>),
				),
				makePackageChoice(
					makeChoice("tpl", "Old template", "Template", {
						templatePath: "Templates/Note.md",
						fileNameFormat: { enabled: true, format: "  " },
					} as Partial<ITemplateChoice>),
				),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["cap", "import"], ["tpl", "import"]]),
		});

		expect((result.updatedChoices[0] as ICaptureChoice).format).toEqual({ enabled: false, format: "" });
		expect((result.updatedChoices[1] as ITemplateChoice).fileNameFormat).toEqual({ enabled: false, format: "  " });
	});

	it("carries an exported Template's legacy file-exists setting over", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [
				makePackageChoice(
					makeChoice("old", "Old template", "Template", {
						templatePath: "Templates/Meeting.md",
						setFileExistsBehavior: true,
						fileExistsMode: "Increment the file name",
					} as Partial<IChoice>),
				),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["old", "import"]]),
		});

		const template = result.updatedChoices[0] as ITemplateChoice & Record<string, unknown>;
		expect(template.fileExistsBehavior).toEqual({ kind: "apply", mode: "increment" });
		expect(template.setFileExistsBehavior).toBeUndefined();
		expect(template.fileExistsMode).toBeUndefined();
		expect(template.folder).toMatchObject({ enabled: false, folders: [] });
	});

	it("normalizes a partial Capture a Macro runs as a nested choice", async () => {
		const { app } = createFakeApp();
		const macroChoice = {
			...makeChoice("macro", "Macro", "Macro"),
			macro: {
				id: "macro-def",
				name: "Macro",
				commands: [
					{
						id: "step",
						name: "Log",
						type: CommandType.NestedChoice,
						choice: makeChoice("step-capture", "Log", "Capture", { captureTo: "Log.md" } as Partial<ICaptureChoice>),
					} as INestedChoiceCommand,
				],
			},
			runOnStartup: false,
		} as IMacroChoice;

		const result = await importPackage({
			app,
			pkg: makePackage({ choices: [makePackageChoice(macroChoice)] }),
			choiceDecisions: decisions([["macro", "import"]]),
		});

		const step = (result.updatedChoices[0] as IMacroChoice).macro.commands[0] as INestedChoiceCommand;
		expect(step.choice).toMatchObject({
			captureTo: "Log.md",
			insertAfter: { enabled: false },
			createFileIfItDoesntExist: { enabled: false },
		});
	});

	it("normalizes partial choices anywhere inside a tree a nested choice embeds", async () => {
		const { app } = createFakeApp();
		const deepCapture = makeChoice("deep", "Deep", "Capture", { captureTo: "Deep.md" } as Partial<ICaptureChoice>);
		const embeddedMacro = {
			...makeChoice("inner-macro", "Inner", "Macro"),
			macro: {
				id: "inner-def",
				name: "Inner",
				commands: [{ id: "inner-step", name: "Deep", type: CommandType.NestedChoice, choice: deepCapture } as INestedChoiceCommand],
			},
			runOnStartup: false,
		} as IMacroChoice;
		const embeddedFolder = makeMulti("embedded-folder", "Embedded", [
			makeChoice("folder-capture", "In folder", "Capture", { captureTo: "Folder.md" } as Partial<ICaptureChoice>),
			embeddedMacro,
		]);
		const macroChoice = {
			...makeChoice("macro", "Macro", "Macro"),
			macro: {
				id: "macro-def",
				name: "Macro",
				commands: [{ id: "step", name: "Pick", type: CommandType.NestedChoice, choice: embeddedFolder } as INestedChoiceCommand],
			},
			runOnStartup: false,
		} as IMacroChoice;

		const result = await importPackage({
			app,
			pkg: makePackage({ choices: [makePackageChoice(macroChoice)] }),
			choiceDecisions: decisions([["macro", "import"]]),
		});

		const folder = ((result.updatedChoices[0] as IMacroChoice).macro.commands[0] as INestedChoiceCommand).choice as IMultiChoice;
		const [folderCapture, innerMacro] = folder.choices ?? [];
		const deep = ((innerMacro as IMacroChoice).macro.commands[0] as INestedChoiceCommand).choice;
		for (const capture of [folderCapture, deep]) {
			expect(capture).toMatchObject({ insertAfter: { enabled: false }, createFileIfItDoesntExist: { enabled: false } });
		}
	});

	it("converts legacy file-opening settings instead of replacing them with defaults", async () => {
		const { app } = createFakeApp();
		const pkg = makePackage({
			choices: [
				makePackageChoice(
					makeChoice("legacy", "Legacy", "Template", {
						templatePath: "Templates/Meeting.md",
						openFile: true,
						openFileInNewTab: { enabled: true, direction: "horizontal", focus: false },
						openFileInMode: "source",
					} as Partial<IChoice>),
				),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["legacy", "import"]]),
		});

		expect((result.updatedChoices[0] as ITemplateChoice).fileOpening).toEqual({
			location: "split",
			direction: "horizontal",
			mode: "source",
			focus: false,
		});
	});

	it("normalizes a partial Capture inside an imported folder", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Capture", { captureTo: "Inbox.md" } as Partial<ICaptureChoice>);
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [child])),
				makePackageChoice(child, "folder", ["Folder", "Child"]),
			],
		});

		const result = await importPackage({
			app,
			pkg,
			choiceDecisions: decisions([["folder", "import"], ["child", "import"]]),
		});

		const imported = (result.updatedChoices[0] as IMultiChoice).choices?.[0] as ICaptureChoice;
		expect(imported.captureTo).toBe("Inbox.md");
		expect(imported.insertAfter?.enabled).toBe(false);
		expect(imported.createFileIfItDoesntExist?.enabled).toBe(false);
	});
});

// "Import" adds a choice and never replaces one (the docs' promise); an
// existing id needs overwrite, duplicate or skip.
describe("applyPackageImport - import never replaces", () => {
	it("refuses an import decision, or no decision, for an id already in the vault", async () => {
		for (const choiceDecisions of [decisions([["dup", "import"]]), []]) {
			const { app, state } = createFakeApp();
			const existing: IChoice[] = [makeChoice("dup", "Mine", "Template")];
			const pkg = makePackage({
				choices: [makePackageChoice(makeChoice("dup", "Theirs", "Template"))],
				assets: [packageAsset("template", "templates/theirs.md", encodeToBase64("x"))],
			});

			await expect(importPackage({ app, existingChoices: existing, pkg, choiceDecisions })).rejects.toThrow(
				/Already in this vault: "Theirs"/,
			);
			expect(existing).toEqual([makeChoice("dup", "Mine", "Template")]);
			expect(state.writes.size).toBe(0);
		}
	});

	it("refuses a nested choice already in the vault even when its folder is new", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Capture");
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [child])),
				makePackageChoice(child, "folder", ["Folder", "Child"]),
			],
		});

		await expect(importPackage({
			app,
			existingChoices: [makeChoice("child", "Mine", "Capture")],
			pkg,
			choiceDecisions: decisions([["folder", "import"], ["child", "import"]]),
		})).rejects.toThrow(/Already in this vault: "Child"/);
	});

	it("imports a child that exists when its folder is duplicated, since it gets a fresh id", async () => {
		const { app } = createFakeApp();
		const child = makeChoice("child", "Child", "Capture");
		const pkg = makePackage({
			choices: [
				makePackageChoice(makeMulti("folder", "Folder", [child])),
				makePackageChoice(child, "folder", ["Folder", "Child"]),
			],
		});

		const result = await importPackage({
			app,
			existingChoices: [makeMulti("folder", "Folder", [makeChoice("child", "Mine", "Capture")])],
			pkg,
			choiceDecisions: decisions([["folder", "duplicate"], ["child", "import"]]),
		});

		expect(result.overwrittenChoiceIds).toEqual([]);
		expect(result.updatedChoices).toHaveLength(2);
		expect(((result.updatedChoices[0] as IMultiChoice).choices?.[0] as IChoice).name).toBe("Mine");
	});
});
