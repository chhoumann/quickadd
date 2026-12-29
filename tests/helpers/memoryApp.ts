import { type App, getFrontMatterInfo, parseYaml, stringifyYaml, TFile, TFolder } from "obsidian";
import { vi } from "vitest";

/**
 * An `App` whose vault is held in memory. An engine runs against it from start to
 * finish and a test checks what it wrote, instead of stubbing the steps between.
 * `notes` maps paths to text. Tags and front matter are read from that text.
 */
export function createMemoryApp(notes: Record<string, string> = {}) {
	const texts = new Map<string, string>();
	const entries = new Map<string, TFile | TFolder>();
	const trashed: string[] = [];

	const addFolder = (path: string) => {
		if (path && !entries.has(path)) entries.set(path, Object.assign(new TFolder(), { path, name: path.split("/").at(-1) }));
	};
	const add = (path: string, text: string): TFile => {
		if (texts.has(path)) throw new Error("File already exists.");
		const name = path.split("/").at(-1) ?? path;
		const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
		const folder = path.slice(0, -name.length - 1);
		folder.split("/").forEach((_, index, parts) => addFolder(parts.slice(0, index + 1).join("/")));
		const file = Object.assign(new TFile(), {
			path, name, extension, basename: extension ? name.slice(0, -extension.length - 1) : name,
			stat: { mtime: 0, ctime: 0, size: text.length },
		});
		entries.set(path, file);
		texts.set(path, text);
		return file;
	};
	for (const [path, text] of Object.entries(notes)) add(path, text);

	const read = (path: string): string => {
		const text = texts.get(path);
		if (text === undefined) throw new Error(`No such file: ${path}`);
		return text;
	};
	const frontmatterOf = (text: string): Record<string, unknown> => {
		const { exists, frontmatter } = getFrontMatterInfo(text);
		return (exists && (parseYaml(frontmatter) as Record<string, unknown> | null)) || {};
	};
	const files = () => [...entries.values()].filter((entry) => entry instanceof TFile);

	const app = {
		vault: {
			adapter: { exists: vi.fn(async (path: string) => path === "" || entries.has(path)) },
			getAbstractFileByPath: vi.fn((path: string) => entries.get(path) ?? null),
			getFiles: files,
			getMarkdownFiles: () => files().filter((file) => file.extension === "md"),
			getAllLoadedFiles: () => [...entries.values()],
			getRoot: () => Object.assign(new TFolder(), { path: "/" }),
			getConfig: () => undefined,
			read: vi.fn(async (file: TFile) => read(file.path)),
			cachedRead: vi.fn(async (file: TFile) => read(file.path)),
			create: vi.fn(async (path: string, text: string) => add(path, text)),
			createBinary: vi.fn(async (path: string) => add(path, "")),
			createFolder: vi.fn(async (path: string) => addFolder(path)),
			modify: vi.fn(async (file: TFile, text: string) => { texts.set(file.path, text); }),
			process: vi.fn(async (file: TFile, change: (text: string) => string) => {
				texts.set(file.path, change(read(file.path)));
				return read(file.path);
			}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({
				frontmatter: frontmatterOf(read(file.path)),
				tags: [...read(file.path).matchAll(/(?<=^|\s)#[\w/-]+/g)].map(([tag]) => ({ tag })),
			}),
			isUserIgnored: () => false,
			getFirstLinkpathDest: (linkpath: string) => {
				const wanted = linkpath.replace(/\.md$/, "");
				return files().find((file) => file.path.replace(/\.md$/, "") === wanted || file.basename === wanted) ?? null;
			},
		},
		fileManager: {
			processFrontMatter: vi.fn(async (file: TFile, change: (frontmatter: Record<string, unknown>) => void) => {
				const text = read(file.path);
				const frontmatter = frontmatterOf(text);
				change(frontmatter);
				texts.set(file.path, `---\n${stringifyYaml(frontmatter)}---\n${text.slice(getFrontMatterInfo(text).contentStart)}`);
			}),
			trashFile: vi.fn(async (file: TFile) => {
				trashed.push(file.path);
				entries.delete(file.path);
				texts.delete(file.path);
			}),
			generateMarkdownLink: (file: TFile) => `[[${file.extension === "md" ? file.basename : file.name}]]`,
			getAvailablePathForAttachment: async (name: string) => name,
			getNewFileParent: () => ({ path: "" }),
		},
		workspace: {
			getActiveFile: vi.fn((): TFile | null => null),
			getActiveViewOfType: vi.fn((): unknown => null),
			getLeavesOfType: () => [],
			getMostRecentLeaf: () => null,
			getLastOpenFiles: vi.fn((): string[] => []),
			on: () => ({}),
			offref: () => {},
			trigger: vi.fn(),
		},
		plugins: { plugins: {} as Record<string, unknown> },
		internalPlugins: { plugins: {} as Record<string, unknown> },
	};

	return {
		app: app as unknown as App,
		/** The same `app`, with its spies. */
		spies: app,
		trashed,
		/** A note's text now, or undefined when there is no such note. */
		read: (path: string) => texts.get(path),
		write: (path: string, text: string) => { texts.set(path, text); },
		file: (path: string) => {
			const file = entries.get(path);
			if (!(file instanceof TFile)) throw new Error(`No such file: ${path}`);
			return file;
		},
	};
}

/** Puts a Templater in `memory` that renders a note's text with `render`. */
export function installTemplater(memory: ReturnType<typeof createMemoryApp>, render: (text: string) => string) {
	const teardown = vi.fn(async () => {});
	memory.spies.plugins.plugins["templater-obsidian"] = {
		settings: { trigger_on_file_creation: false },
		templater: {
			files_with_pending_templates: new Set<string>(),
			functions_generator: { teardown },
			parse_template: async (_config: unknown, text: string) => render(text),
			overwrite_file_commands: async ({ path }: TFile) => memory.write(path, render(memory.read(path) ?? "")),
		},
	};
	return {
		/** Whether other plugins were told that Templater is done, which QuickAdd does once its note is written. */
		announced: () => memory.spies.workspace.trigger.mock.calls.some(([event]) => event === "templater:all-templates-executed"),
		teardown,
	};
}
