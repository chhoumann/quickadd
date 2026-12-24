// @ts-check
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import { defineConfig } from "astro/config";
import { createObsidianDocsConfig } from "./src/obsidian-guide-theme/config/createObsidianDocsConfig.ts";
import { renderMermaid } from "./src/obsidian-guide-theme/lib/mermaid.ts";
import { labelCells } from "./src/label-cells.ts";
import { wrapTables } from "./src/obsidian-guide-theme/lib/wrap-tables.ts";

/**
 * Every docs page must pin its URL with `slug:` frontmatter - without it,
 * Astro lowercases the generated slug and the page's historical MixedCase
 * URL silently changes. Fail the build instead.
 * @returns {import("astro").AstroIntegration}
 */
function enforceExplicitSlugs() {
	return {
		name: "quickadd:enforce-explicit-slugs",
		hooks: {
			"astro:config:setup": () => {
				const root = fileURLToPath(new URL("./src/content/docs/", import.meta.url));
				const missing = globSync("**/*.md", { cwd: root }).filter(
					(file) =>
						!/^slug:/m.test(
							readFileSync(root + file, "utf8").split("\n---\n", 2)[0] ?? "",
						),
				);
				if (missing.length > 0) {
					throw new Error(
						`Docs pages missing explicit "slug:" frontmatter (URLs would silently change): ${missing.join(", ")}`,
					);
				}
			},
		},
	};
}

const themeMarkdownContent = fileURLToPath(
	new URL("./src/obsidian-guide-theme/components/MarkdownContent.astro", import.meta.url),
);
const markdownContent = fileURLToPath(
	new URL("./src/components/MarkdownContent.astro", import.meta.url),
);

/**
 * The shared theme owns the MarkdownContent override, and its copy must stay
 * byte-identical. Starlight's import of it resolves to our wrapper instead,
 * which adds the package card and the examples overview, and renders the theme's
 * component inside.
 * @returns {NonNullable<NonNullable<import("astro").AstroUserConfig["vite"]>["plugins"]>[number]}
 */
function siteContent() {
	return {
		name: "quickadd:site-content",
		enforce: "pre",
		/**
		 * @this {{ resolve: (source: string, importer?: string, options?: object) => Promise<{ id: string } | null> }}
		 * @param {string} source
		 * @param {string | undefined} importer
		 * @param {object} options
		 */
		async resolveId(source, importer, options) {
			if (importer === markdownContent || !source.endsWith("MarkdownContent.astro")) return null;
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			return resolved?.id === themeMarkdownContent ? markdownContent : null;
		},
	};
}

/**
 * Fontsource swaps Inter and JetBrains Mono in whenever they arrive, which
 * rewraps the text and moves the page. With `optional`, a font that is late on a
 * first visit is used from the next page on instead.
 * @type {NonNullable<import("astro").AstroUserConfig["vite"]>["css"]}
 */
const css = {
	postcss: {
		plugins: [
			{
				postcssPlugin: "quickadd:optional-fonts",
				Declaration: {
					"font-display": (decl) => {
						if (decl.value === "swap" && decl.source?.input.file?.includes("@fontsource")) decl.value = "optional";
					},
				},
			},
		],
	},
};

/** @type {{ label: string, items: string[] }[]} */
const groups = [
	{
		label: "Start here",
		items: ["docs", "docs/Choices/Packages", "docs/ComingFromTemplater", "docs/ManualInstallation"],
	},
	{
		label: "The four choice types",
		items: [
			"docs/Choices/TemplateChoice",
			"docs/Choices/CaptureChoice",
			"docs/Choices/MacroChoice",
			"docs/Choices/MultiChoice",
		],
	},
	{
		label: "Placeholders and prompts",
		items: [
			"docs/FormatSyntax",
			"docs/ControllingPrompts",
			"docs/Advanced/onePageInputs",
			"docs/SuggesterSystem",
			"docs/GlobalVariables",
		],
	},
	{
		label: "Settings and features",
		items: ["docs/Settings", "docs/ApplyTemplateToNote", "docs/TemplatePropertyTypes", "docs/AIAssistant"],
	},
	{ label: "Examples", items: ["docs/Examples"] },
	{
		label: "Every day",
		items: [
			"docs/Examples/Capture_QuickInbox",
			"docs/Examples/Capture_ToDailyNote",
			"docs/Examples/Macro_BrainDump",
			"docs/Examples/Template_AddAnInboxItem",
			"docs/Examples/Macro_CaptureInboxGps",
			"docs/Examples/Template_MeetingNotes",
			"docs/Examples/Macro_DailyShutdown",
		],
	},
	{
		label: "Books, movies, and tasks",
		items: [
			"docs/Examples/Macro_BookFinder",
			"docs/Examples/Template_AutomaticBookNotesFromReadwise",
			"docs/Examples/Macro_LogBookToDailyJournal",
			"docs/Examples/Macro_MovieAndSeriesScript",
			"docs/Examples/Capture_AddTaskToKanbanBoard",
			"docs/Examples/Capture_FetchTasksFromTodoist",
			"docs/Examples/Macro_TogglManager",
		],
	},
	{
		label: "Organize your vault",
		items: [
			"docs/Examples/Template_CreateMOCNoteWithLinkDashboard",
			"docs/Examples/Capture_InsertBaseTemplateIntoActiveFile",
			"docs/Examples/Capture_CanvasCapture",
			"docs/Examples/Macro_Zettelizer",
			"docs/Examples/Macro_MoveNotesWithATagToAFolder",
			"docs/Examples/Macro_ChangePropertyInDailyNotes",
			"docs/Examples/Macro_MigrateDataviewProperties",
			"docs/Examples/Macro_AddLocationLongLatFromAddress",
		],
	},
	{
		label: "Scripting and API",
		items: [
			"docs/Advanced/ScriptingGuide",
			"docs/VariablesDataFlow",
			"docs/InlineScripts",
			"docs/UserScripts",
			"docs/Advanced/scriptsWithSettings",
			"docs/Advanced/APIOverview",
			"docs/QuickAddAPI",
		],
	},
	{
		label: "Run from outside Obsidian",
		items: [
			"docs/Advanced/TriggerQuickAddFromOutsideObsidian",
			"docs/Advanced/ObsidianUri",
			"docs/Advanced/CLI",
			"docs/Advanced/RaycastExtension",
			"docs/Misc/AHK_OpenQuickAddFromDesktop",
		],
	},
	{ label: "Help", items: ["docs/FAQ"] },
];

/**
 * The sidebar Starlight gets: the three example groups nest under "Examples",
 * and every group starts closed (Starlight opens the one with the current
 * page). The theme's search list and llms.txt read the site config as
 * JSON and only know flat groups, so `toJSON` hands them those.
 * @returns {typeof groups}
 */
function nestExamples() {
	const nested = ["Every day", "Books, movies, and tasks", "Organize your vault"];
	const sidebar = groups
		.filter((group) => !nested.includes(group.label))
		.map((group) => ({
			...group,
			collapsed: true,
			items:
				group.label === "Examples"
					? [...group.items, ...groups.filter((g) => nested.includes(g.label)).map((g) => ({ ...g, collapsed: true }))]
					: group.items,
		}));
	return /** @type {any} */ (Object.assign(sidebar, { toJSON: () => groups }));
}
const sidebar = nestExamples();

const config = createObsidianDocsConfig({
	name: "QuickAdd",
	slug: "quickadd",
	icon: { src: "/img/quickadd-icon.png" },
	tagline: "One hotkey to log a line, create a note from a template, or run a whole workflow in Obsidian.",
	repoUrl: "https://github.com/chhoumann/quickadd",
	siteUrl: "https://quickadd.obsidian.guide",
	editBaseUrl: "https://github.com/chhoumann/quickadd/edit/master/docs/",
	sidebar,
	head: [
		...["font-fallbacks.css", "docs.css"].map((file) => ({
			tag: /** @type {const} */ ("style"),
			content: readFileSync(new URL(`./src/styles/${file}`, import.meta.url), "utf8"),
		})),
		{
			tag: "meta",
			attrs: { property: "og:image", content: "https://quickadd.obsidian.guide/img/quickadd-logo.png" },
		},
	],
});

// `## Heading {#custom-id}` anchors, kept from the Docusaurus site so inbound
// links keep working. Same processor as the theme's, plus heading attributes
// and labelled table cells.
config.markdown = {
	processor: satteri({
		features: { headingAttributes: true },
		mdastPlugins: [renderMermaid],
		hastPlugins: [labelCells, wrapTables],
	}),
};
// Some screen-recording GIFs exceed sharp's default pixel safety limit
// (frames x width x height). All images here are repo-authored.
config.image = {
	service: { entrypoint: "astro/assets/services/sharp", config: { limitInputPixels: false } },
};
config.integrations = [enforceExplicitSlugs(), ...(config.integrations ?? [])];
config.vite = { plugins: [siteContent()], css };

export default defineConfig(config);
