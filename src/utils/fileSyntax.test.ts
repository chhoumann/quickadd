import { describe, expect, it } from "vitest";
import {
	buildFileDisplayInfos,
	canonicalizeOnePageFileValue,
	decodeFileValue,
	FILE_CUSTOM_PREFIX,
	FILE_PICK_PREFIX,
	FILE_VARIABLE_PREFIX,
	parseFileToken,
} from "./fileSyntax";

describe("parseFileToken", () => {
	it("returns null for an empty folder", () => {
		expect(parseFileToken("")).toBeNull();
		expect(parseFileToken("|link")).toBeNull();
		expect(parseFileToken("  ")).toBeNull();
	});

	it("parses a bare folder with the default name mode", () => {
		const parsed = parseFileToken("People");
		expect(parsed?.folderPath).toBe("People");
		expect(parsed?.mode).toBe("name");
		expect(parsed?.optional).toBe(false);
		expect(parsed?.allowCustomInput).toBe(false);
		expect(parsed?.filter.folder).toBe("People");
	});

	it("parses the mode flags (last one wins)", () => {
		expect(parseFileToken("People|link")?.mode).toBe("link");
		expect(parseFileToken("People|path")?.mode).toBe("path");
		expect(parseFileToken("People|name")?.mode).toBe("name");
		expect(parseFileToken("People|link|path")?.mode).toBe("path");
	});

	it.each([
		{
			name: "parses optional and custom bare flags",
			input: "People|optional|custom",
			expected: { optional: true, allowCustomInput: true },
		},
		{
			name: "parses an explicit multi-select format",
			input: "People|multi|format:yaml",
			expected: { multiSelect: true, multiFormat: "yaml" },
		},
		{
			name: "parses |format:spaced",
			input: "People|multi|format:spaced",
			expected: { multiSelect: true, multiFormat: "spaced" },
		},
		{
			name: "parses label and the |name: alias",
			input: "People|link|label:Pick a person|name:reviewer",
			expected: { label: "Pick a person", aliasName: "reviewer", variableKey:
			`${FILE_VARIABLE_PREFIX}name=reviewer|folder=People` },
		},
	])("$name", ({ input, expected }) => {
		expect(parseFileToken(input)).toEqual(expect.objectContaining(expected));
	});

	it("parses multi-select as FILE behavior", () => {
		const parsed = parseFileToken("People|multi");
		expect(parsed?.multiSelect).toBe(true);
		expect(parsed?.multiFormat).toBe("auto");
		expect(parsed?.variableKey).toContain("|multi");
	});

	it("warns on |format: without |multi, even |format:auto", () => {
		const warnings: string[] = [];
		const parsed = parseFileToken("People|format:auto", {
			warn: (msg) => warnings.push(msg),
		});
		expect(parsed?.multiFormat).toBe("auto");
		expect(warnings.some((m) => m.includes("needs |multi"))).toBe(true);
	});

	it("reuses the FIELD filter grammar (folder/tag/exclude-*)", () => {
		const parsed = parseFileToken(
			"fields/people|tag:topic|exclude-folder:Archive|exclude-tag:wip|exclude-file:tmp.md",
		);
		expect(parsed?.filter.folder).toBe("fields/people");
		expect(parsed?.filter.tags).toEqual(["topic"]);
		expect(parsed?.filter.excludeFolders).toEqual(["Archive"]);
		expect(parsed?.filter.excludeTags).toEqual(["wip"]);
		expect(parsed?.filter.excludeFiles).toEqual(["tmp.md"]);
	});

	it("takes property filters from the same grammar", () => {
		const parsed = parseFileToken("Scenes|property:work=Dune|exclude-property:archived=true");
		expect(parsed?.filter.properties).toEqual([{ field: "work", value: "Dune" }]);
		expect(parsed?.filter.excludeProperties).toEqual([{ field: "archived", value: "true" }]);
	});

	it("keeps a wikilink's alias pipe inside a property filter", () => {
		const parsed = parseFileToken("Scenes|property:work=[[Dune|the novel]]|link");
		expect(parsed?.filter.properties).toEqual([{ field: "work", value: "[[Dune|the novel]]" }]);
		expect(parsed?.mode).toBe("link");
	});

	it("lists Markdown notes only unless |type: is given", () => {
		expect(parseFileToken("People")?.extensions).toBeUndefined();
		expect(parseFileToken("People|type:any")?.extensions).toBe("any");
		expect(parseFileToken("People|type:any|type:image")?.extensions).toBe("any");
	});

	it("expands |type: categories and takes other values as extensions", () => {
		const extensions = parseFileToken(
			"Attachments|type:image,PDF|type:.canvas",
		)?.extensions;
		expect(extensions).toBeInstanceOf(Set);
		expect([...(extensions as Set<string>)].sort()).toEqual([
			"avif", "bmp", "canvas", "gif", "jpeg", "jpg", "pdf", "png", "svg", "webp",
		]);
	});

	describe("variableKey identity", () => {
		it("differs by mode (independent prompts by default)", () => {
			const name = parseFileToken("People")!.variableKey;
			const link = parseFileToken("People|link")!.variableKey;
			expect(name).not.toBe(link);
		});

		it("collapses slash variants of the same folder", () => {
			const a = parseFileToken("People")!.variableKey;
			const b = parseFileToken("/People")!.variableKey;
			const c = parseFileToken("People/")!.variableKey;
			expect(a).toBe(b);
			expect(b).toBe(c);
		});

		it("is order-insensitive across filters", () => {
			const a = parseFileToken("People|tag:a|tag:b")!.variableKey;
			const b = parseFileToken("People|tag:b|tag:a")!.variableKey;
			expect(a).toBe(b);
		});

		it("differs by property filter, so two filtered pickers over one folder prompt apart", () => {
			const base = parseFileToken("People")!.variableKey;
			const authors = parseFileToken("People|property:role=author")!.variableKey;
			const editors = parseFileToken("People|property:role=editor")!.variableKey;
			const active = parseFileToken("People|exclude-property:role=author")!.variableKey;
			expect(new Set([base, authors, editors, active]).size).toBe(4);
		});

		it("scopes a shared |name: to the property filter", () => {
			const authors = parseFileToken("People|property:role=author|name:who")!.variableKey;
			expect(parseFileToken("People|link|property:role=author|name:who")!.variableKey).toBe(authors);
			expect(parseFileToken("People|name:who")!.variableKey).not.toBe(authors);
		});

		it("differs by optional/custom flags", () => {
			const base = parseFileToken("People")!.variableKey;
			expect(parseFileToken("People|optional")!.variableKey).not.toBe(base);
			expect(parseFileToken("People|custom")!.variableKey).not.toBe(base);
		});

		it("differs by label (distinct prompts, e.g. Author vs Reviewer)", () => {
			const author = parseFileToken("People|label:Author")!.variableKey;
			const reviewer = parseFileToken("People|label:Reviewer")!.variableKey;
			expect(author).not.toBe(reviewer);
		});

		it("shares the key across tokens with the same |name: and folder", () => {
			const a = parseFileToken("People|link|name:r")!.variableKey;
			const b = parseFileToken("People|name:r")!.variableKey;
			expect(a).toBe(b);
		});

		it("does NOT share |name: across different folders", () => {
			const people = parseFileToken("People|name:ref")!.variableKey;
			const projects = parseFileToken("Projects|name:ref")!.variableKey;
			expect(people).not.toBe(projects);
		});

		it("does NOT share |name: across different filters (different file lists)", () => {
			const pub = parseFileToken("People|tag:public|name:ref")!.variableKey;
			const priv = parseFileToken("People|tag:private|name:ref")!.variableKey;
			expect(pub).not.toBe(priv);
		});

		it("does NOT share |name: across different file types", () => {
			const notes = parseFileToken("Inbox|name:ref")!.variableKey;
			const images = parseFileToken("Inbox|type:image|name:ref")!.variableKey;
			expect(notes).not.toBe(images);
		});

		it("does NOT collapse a comma-bearing filter value with two separate values", () => {
			// `exclude-folder:a,b` is a single folder literally named "a,b" (the
			// grammar only splits on `|`), whereas two `exclude-folder:` parts are
			// two distinct folders. They scope different file lists and must keep
			// distinct identities - a `,`-joined signature would collapse both to
			// `xfolder=a,b` and silently reuse one token's pick for the other.
			const single = parseFileToken("People|exclude-folder:a,b")!.variableKey;
			const split = parseFileToken(
				"People|exclude-folder:a|exclude-folder:b",
			)!.variableKey;
			expect(single).not.toBe(split);
		});

		it("keeps comma-bearing tag/exclude-tag/exclude-file values distinct from split values", () => {
			expect(parseFileToken("People|tag:a,b")!.variableKey).not.toBe(
				parseFileToken("People|tag:a|tag:b")!.variableKey,
			);
			expect(parseFileToken("People|exclude-tag:a,b")!.variableKey).not.toBe(
				parseFileToken("People|exclude-tag:a|exclude-tag:b")!.variableKey,
			);
			expect(parseFileToken("People|exclude-file:a,b")!.variableKey).not.toBe(
				parseFileToken("People|exclude-file:a|exclude-file:b")!.variableKey,
			);
		});

		it("DOES share |name: across modes within the same scope", () => {
			const name = parseFileToken("People|tag:x|name:ref")!.variableKey;
			const link = parseFileToken("People|tag:x|link|name:ref")!.variableKey;
			const path = parseFileToken("People|tag:x|path|name:ref")!.variableKey;
			expect(name).toBe(link);
			expect(link).toBe(path);
		});
	});
});

describe("decodeFileValue", () => {
	it("classifies empty, file, custom, and raw", () => {
		expect(decodeFileValue("")).toEqual({ kind: "empty" });
		expect(decodeFileValue(undefined)).toEqual({ kind: "empty" });
		expect(decodeFileValue(`${FILE_PICK_PREFIX}People/Tom.md`)).toEqual({
			kind: "file",
			path: "People/Tom.md",
		});
		expect(decodeFileValue(`${FILE_CUSTOM_PREFIX}Alice`)).toEqual({
			kind: "custom",
			text: "Alice",
		});
		expect(decodeFileValue("People/Tom.md")).toEqual({
			kind: "raw",
			value: "People/Tom.md",
		});
	});
});

describe("canonicalizeOnePageFileValue", () => {
	const picks = [
		`${FILE_PICK_PREFIX}People/Tom.md`,
		`${FILE_PICK_PREFIX}People/Jack.md`,
	];

	it("keeps an exact encoded pick as-is", () => {
		expect(
			canonicalizeOnePageFileValue(`${FILE_PICK_PREFIX}People/Tom.md`, picks),
		).toBe(`${FILE_PICK_PREFIX}People/Tom.md`);
	});

	it("wraps typed text as custom", () => {
		expect(canonicalizeOnePageFileValue("Alice", picks)).toBe(
			`${FILE_CUSTOM_PREFIX}Alice`,
		);
	});

	it("does NOT let a typed @file: sentinel spoof a pick", () => {
		// User types the internal sentinel verbatim into a |custom field.
		const spoof = `${FILE_PICK_PREFIX}Archive/Secret.md`;
		const out = canonicalizeOnePageFileValue(spoof, picks);
		// It is treated as literal custom text, not a real pick.
		expect(out).toBe(`${FILE_CUSTOM_PREFIX}${spoof}`);
		expect(decodeFileValue(out)).toEqual({ kind: "custom", text: spoof });
	});

	it("leaves empty (skip) untouched", () => {
		expect(canonicalizeOnePageFileValue("", picks)).toBe("");
	});
});

type LabelRow = { path: string; title?: string; h1s: string[]; h2s?: string[]; label: string };

describe("buildFileDisplayInfos labels", () => {
	const buildFileDisplayLabels = (...args: Parameters<typeof buildFileDisplayInfos>) =>
		buildFileDisplayInfos(...args).map((info) => info.label);

	const makeFile = (path: string) => {
		const segment = path.split("/").pop() ?? path;
		const basename = segment.replace(/\.md$/, "");
		const parentPath = path.includes("/")
			? path.slice(0, path.lastIndexOf("/"))
			: "/";
		return { basename, parent: { path: parentPath } } as never;
	};

	it("uses bare basenames when unambiguous", () => {
		const labels = buildFileDisplayLabels([
			makeFile("People/Tom.md"),
			makeFile("People/Jack.md"),
		]);
		expect(labels).toEqual(["Tom", "Jack"]);
	});

	it("disambiguates duplicate labels with the parent folder", () => {
		const labels = buildFileDisplayLabels([
			makeFile("Companies/Apple.md"),
			makeFile("Fruits/Apple.md"),
		]);
		expect(labels).toEqual(["Apple - Companies", "Apple - Fruits"]);
	});

	it("prefers frontmatter title and keeps basename searchable", () => {
		const file = makeFile("People/01HX.md");
		const labels = buildFileDisplayLabels([file], () => ({
			frontmatter: { title: "Ada Lovelace" },
		} as never));
		expect(labels).toEqual(["Ada Lovelace (01HX)"]);
	});

	it("falls back to the first H1 of an ID-named note without a title property", () => {
		const file = makeFile("People/202610061432.md");
		const labels = buildFileDisplayLabels([file], () => ({
			headings: [{ heading: "Ada Lovelace", level: 1 }],
		} as never));
		expect(labels).toEqual(["Ada Lovelace (202610061432)"]);
	});

	it.each<LabelRow>([
		{ path: "Projects/Garden plan.md", h1s: ["Log", "Ideas"], label: "Garden plan" },
		{ path: "Projects/Reading list.md", h1s: ["Background"], label: "Reading list" },
		{ path: "Daily/2026-10-06.md", h1s: ["Log"], label: "2026-10-06" },
		{
			path: "Zettel/202610061432.md",
			h1s: ["Coffee brewing ratios", "References"],
			label: "Coffee brewing ratios (202610061432)",
		},
		{
			path: "Zettel/3f2b8c1e-6d4a-4f1b-9c2e-7a5d8e9f0b1c.md",
			h1s: ["Ada Lovelace"],
			label: "Ada Lovelace (3f2b8c1e-6d4a-4f1b-9c2e-7a5d8e9f0b1c)",
		},
		{
			path: "Zettel/3f2b8c1e6d4a4f1b9c2e7a5d8e9f0b1c.md",
			h1s: ["Ada Lovelace"],
			label: "Ada Lovelace (3f2b8c1e6d4a4f1b9c2e7a5d8e9f0b1c)",
		},
		{
			path: "Zettel/3f2b8c1e-6d4a4f1b-9c2e-7a5d8e9f0b1c.md",
			h1s: ["Ada Lovelace"],
			label: "3f2b8c1e-6d4a4f1b-9c2e-7a5d8e9f0b1c",
		},
		{
			path: "Zettel/01HX3K5Z8Q9R2T4V6W7Y0A1B2C.md",
			h1s: ["Ada Lovelace"],
			label: "Ada Lovelace (01HX3K5Z8Q9R2T4V6W7Y0A1B2C)",
		},
		{ path: "Zettel/202610061433.md", h1s: [], label: "202610061433" },
		{ path: "Zettel/202610061434.md", h1s: [], h2s: ["Section"], label: "202610061434" },
		{
			path: "Projects/Garden plan.md",
			title: "Allotment",
			h1s: ["Log"],
			label: "Allotment (Garden plan)",
		},
		{ path: "Gear/4k.md", h1s: ["Monitors"], label: "4k" },
		{ path: "Gear/1080p.md", h1s: ["Monitors"], label: "1080p" },
		{ path: "Work/OKR-2026.md", h1s: ["Goals"], label: "OKR-2026" },
		{ path: "Weekly/2026-W40.md", h1s: ["Log"], label: "2026-W40" },
		{ path: "Tech/K8s.md", h1s: ["Overview"], label: "K8s" },
		...[
			"2x4", "4x4", "24x7", "9to5", "1v1", "100m2", "7up2", "2.0b1", "3.1rc1",
			"2024q1", "2026w40", "1on1", "1920x1080", "2d6", "1d20", "01HZX3",
			"4k120", "1080p60", "1920x1080p", "24x7x365", "4k2k", "0x1F", "01HX",
			"1a2b", "1a2b3", "21.3a1", "21.3a1b", "20261006-1432", "ResearchStrategyAndSystems",
		].map((name) => ({ path: `Misc/${name}.md`, h1s: ["Overview"], label: name })),
	])("labels $path with H1s $h1s as $label", ({ path, title, h1s, h2s = [], label }) => {
		const labels = buildFileDisplayLabels([makeFile(path)], () => ({
			frontmatter: title ? { title } : undefined,
			headings: [
				...h1s.map((heading) => ({ heading, level: 1 })),
				...h2s.map((heading) => ({ heading, level: 2 })),
			],
		} as never));
		expect(labels).toEqual([label]);
	});
});
