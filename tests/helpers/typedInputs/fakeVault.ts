import { App, TFile, type CachedMetadata } from "obsidian";

export interface FakeNote {
	path: string;
	frontmatter?: Record<string, unknown>;
	tags?: string[];
	content?: string;
}

const POSITION = { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 0, offset: 0 } };

function makeFile(path: string): TFile {
	const name = path.split("/").pop() ?? path;
	const dot = name.lastIndexOf(".");
	return Object.assign(new TFile(), {
		path,
		name,
		basename: dot === -1 ? name : name.slice(0, dot),
		extension: dot === -1 ? "" : name.slice(dot + 1),
		stat: { ctime: 0, mtime: 0, size: 0 },
		parent: null,
	});
}

function withoutMd(path: string): string {
	return path.replace(/\.md$/i, "");
}

/** An App whose vault, metadata cache and link resolution answer from `notes`, the way Obsidian does for the shapes the tests use. */
export function fakeVault(notes: readonly FakeNote[]) {
	const files = notes.map((note) => makeFile(note.path));
	const byPath = new Map(files.map((file) => [file.path, file]));
	const metadata = new Map<string, CachedMetadata>(
		notes.map((note) => [
			note.path,
			{
				...(note.frontmatter ? { frontmatter: { ...note.frontmatter, position: POSITION } } : {}),
				...(note.tags ? { tags: note.tags.map((tag) => ({ tag, position: POSITION })) } : {}),
			} as CachedMetadata,
		]),
	);
	const contents = new Map(notes.map((note) => [note.path, note.content ?? ""]));
	const markdown = files.filter((file) => file.extension === "md");

	const app = new App();
	app.vault.getMarkdownFiles = () => markdown;
	app.vault.getFiles = () => files;
	app.vault.getAbstractFileByPath = (path: string) => byPath.get(path) ?? null;
	app.vault.cachedRead = async (file: TFile) => contents.get(file.path) ?? "";
	app.metadataCache.getFileCache = (file: TFile) => metadata.get(file.path) ?? null;
	app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
		const wanted = withoutMd(linkpath).toLowerCase();
		return (
			markdown.find((file) => withoutMd(file.path).toLowerCase() === wanted) ??
			markdown.find((file) => withoutMd(file.path).toLowerCase().endsWith(`/${wanted}`)) ??
			null
		);
	};
	app.fileManager.generateMarkdownLink = (file: TFile) => {
		const ambiguous = markdown.filter((other) => other.basename === file.basename).length > 1;
		return `[[${ambiguous ? withoutMd(file.path) : file.basename}]]`;
	};

	const file = (path: string): TFile => {
		const found = byPath.get(path);
		if (!found) throw new Error(`No fake file at ${path}`);
		return found;
	};
	return { app, files, file };
}

/** A writing vault: works, their characters, scenes that reference both, and an archive. */
export const WRITING_VAULT: readonly FakeNote[] = [
	{ path: "Writing/Fiction/Foundation/Foundation.md", frontmatter: { type: "work", genre: "Science Fiction" } },
	{
		path: "Writing/Fiction/Dune/Dune.md",
		frontmatter: { type: "work", Genre: "Science Fiction", series: "[[Dune Saga]]", pages: 412 },
		tags: ["#work"],
	},
	{ path: "Writing/Fiction/Hyperion/Hyperion.md", frontmatter: { type: "work", genre: "Space Opera" } },
	{
		path: "Writing/Fiction/Dune/Characters/Paul.md",
		frontmatter: { type: "character", work: "[[Dune]]", role: "protagonist" },
	},
	{
		path: "Writing/Fiction/Dune/Characters/Jessica.md",
		frontmatter: { type: "character", work: ["[[Writing/Fiction/Dune/Dune]]"], role: "mentor" },
	},
	{
		path: "Writing/Fiction/Foundation/Characters/Hari.md",
		frontmatter: { type: "character", work: "Foundation", role: "" },
	},
	{ path: "Writing/Series/Dune Saga.md", frontmatter: { author: "Frank Herbert" } },
	{
		path: "Writing/Scenes/Arrival.md",
		frontmatter: { work: "[[Dune]]", characters: ["[[Paul]]", "[[Jessica]]"], pov: "[[Paul]]" },
	},
	{ path: "Writing/Scenes/Trial.md", frontmatter: { work: "[[Dune]]", pov: "[[Paul]]" } },
	{ path: "Archive/Old.md", frontmatter: { type: "character", work: "[[Dune]]" }, tags: ["#archived"] },
	{ path: "Root.md" },
	{ path: "Books.base", content: "" },
];
