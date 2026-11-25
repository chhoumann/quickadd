import { App, TFile, TFolder, type CachedMetadata } from "obsidian";
import { parse, stringify } from "yaml";

export interface FakeNote {
	path: string;
	frontmatter?: Record<string, unknown>;
	tags?: string[];
	content?: string;
}

const POSITION = { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 0, offset: 0 } };
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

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

function frontmatterOf(content: string): Record<string, unknown> | undefined {
	const yaml = FRONTMATTER.exec(content)?.[1];
	return yaml === undefined ? undefined : ((parse(yaml) as Record<string, unknown> | null) ?? {});
}

/**
 * An App whose vault, metadata cache and link resolution answer from `notes`,
 * the way Obsidian does for the shapes the tests use. Notes written through
 * the vault are indexed too, their properties read back from their text.
 */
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
	const folders = new Set<string>([""]);
	const folder = (path: string) => Object.assign(new TFolder(), { path, name: path.split("/").pop() ?? "" });

	const write = (file: TFile, content: string) => {
		contents.set(file.path, content);
		const frontmatter = frontmatterOf(content);
		metadata.set(file.path, (frontmatter ? { frontmatter: { ...frontmatter, position: POSITION } } : {}) as CachedMetadata);
	};
	const create = (path: string, content: string): TFile => {
		const created = makeFile(path);
		files.push(created);
		if (created.extension === "md") markdown.push(created);
		byPath.set(path, created);
		write(created, content);
		return created;
	};

	const app = new App();
	app.vault.getMarkdownFiles = () => markdown;
	app.vault.getFiles = () => files;
	app.vault.getAbstractFileByPath = (path: string) => byPath.get(path) ?? (folders.has(path) ? folder(path) : null);
	app.vault.cachedRead = async (file: TFile) => contents.get(file.path) ?? "";
	app.vault.read = app.vault.cachedRead;
	app.vault.create = async (path: string, content: string) => create(path, content);
	app.vault.createFolder = async (path: string) => {
		folders.add(path);
		return folder(path);
	};
	app.vault.modify = async (file: TFile, content: string) => write(file, content);
	app.vault.process = async (file: TFile, transform: (content: string) => string) => {
		const next = transform(contents.get(file.path) ?? "");
		write(file, next);
		return next;
	};
	app.vault.adapter = { exists: async (path: string) => byPath.has(path) || folders.has(path) } as never;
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
	app.fileManager.processFrontMatter = async (file: TFile, update: (frontmatter: Record<string, unknown>) => void) => {
		const content = contents.get(file.path) ?? "";
		const frontmatter = frontmatterOf(content) ?? {};
		update(frontmatter);
		write(file, `---\n${stringify(frontmatter)}---\n${content.replace(FRONTMATTER, "")}`);
	};

	const file = (path: string): TFile => {
		const found = byPath.get(path);
		if (!found) throw new Error(`No fake file at ${path}`);
		return found;
	};
	const read = (path: string): string => contents.get(path) ?? "";
	return { app, files, file, read };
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
