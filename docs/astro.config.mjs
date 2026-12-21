// @ts-check
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import { defineConfig } from "astro/config";
import { createObsidianDocsConfig } from "./src/obsidian-guide-theme/config/createObsidianDocsConfig.ts";
import { renderMermaid } from "./src/obsidian-guide-theme/lib/mermaid.ts";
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
 * which adds the "Get this workflow" package card and renders the theme's
 * component inside.
 * @returns {NonNullable<NonNullable<import("astro").AstroUserConfig["vite"]>["plugins"]>[number]}
 */
function packageCardContent() {
	return {
		name: "quickadd:package-card-content",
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

const config = createObsidianDocsConfig({
	name: "QuickAdd",
	slug: "quickadd",
	icon: { src: "/img/quickadd-icon.png" },
	tagline: "One hotkey to log a line, create a note from a template, or run a whole workflow in Obsidian.",
	repoUrl: "https://github.com/chhoumann/quickadd",
	siteUrl: "https://quickadd.obsidian.guide",
	editBaseUrl: "https://github.com/chhoumann/quickadd/edit/master/docs/",
	sidebar: [
		{
			label: "Start here",
			items: ["docs", "docs/ComingFromTemplater", "docs/Settings", "docs/ManualInstallation"],
		},
		{
			label: "Choices",
			items: [
				"docs/Choices/TemplateChoice",
				"docs/Choices/CaptureChoice",
				"docs/Choices/MacroChoice",
				"docs/Choices/MultiChoice",
				"docs/Choices/Packages",
			],
		},
		{
			label: "Features",
			items: [
				"docs/FormatSyntax",
				"docs/VariablesDataFlow",
				"docs/ControllingPrompts",
				"docs/Advanced/onePageInputs",
				"docs/ApplyTemplateToNote",
				"docs/GlobalVariables",
				"docs/SuggesterSystem",
				"docs/InlineScripts",
				"docs/AIAssistant",
				"docs/TemplatePropertyTypes",
			],
		},
		{
			label: "Capture examples",
			items: [
				"docs/Examples",
				"docs/Examples/Capture_ToDailyNote",
				"docs/Examples/Capture_AddTaskToKanbanBoard",
				"docs/Examples/Capture_FetchTasksFromTodoist",
				"docs/Examples/Capture_InsertBaseTemplateIntoActiveFile",
				"docs/Examples/Capture_CanvasCapture",
			],
		},
		{
			label: "Template examples",
			items: [
				"docs/Examples/Template_AddAnInboxItem",
				"docs/Examples/Template_MeetingNotes",
				"docs/Examples/Template_CreateMOCNoteWithLinkDashboard",
				"docs/Examples/Template_AutomaticBookNotesFromReadwise",
			],
		},
		{
			label: "Macro examples",
			items: [
				"docs/Examples/Macro_BookFinder",
				"docs/Examples/Macro_MovieAndSeriesScript",
				"docs/Examples/Macro_LogBookToDailyJournal",
				"docs/Examples/Macro_CaptureInboxGps",
				"docs/Examples/Macro_BrainDump",
				"docs/Examples/Macro_ChangePropertyInDailyNotes",
				"docs/Examples/Macro_MoveNotesWithATagToAFolder",
				"docs/Examples/Macro_Zettelizer",
				"docs/Examples/Macro_AddLocationLongLatFromAddress",
				"docs/Examples/Macro_TogglManager",
				"docs/Examples/Macro_MigrateDataviewProperties",
			],
		},
		{
			label: "Scripting and API",
			items: [
				"docs/Advanced/ScriptingGuide",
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
	],
	head: [
		{
			// Screenshots get a hairline frame. The ones that ship as a -light/-dark
			// pair (captured at 2x) show only the one that matches the site theme
			// (Astro keeps the file name in the optimized URL), at about the size
			// the UI has in Obsidian.
			tag: "style",
			content: [
				":root[data-theme='light'] .sl-markdown-content img[src*='-dark.'],:root[data-theme='dark'] .sl-markdown-content img[src*='-light.']{display:none}",
				".sl-markdown-content img{border-radius:12px;box-shadow:0 0 0 1px var(--og-line-strong)}",
				".sl-markdown-content img:is([src*='-light.'],[src*='-dark.']){max-width:min(100%,46rem)}",
				".sl-markdown-content img:is([src*='one-page-input-form-'],[src*='date-prompt-']){max-width:min(100%,35rem)}",
			].join(""),
		},
		{
			tag: "meta",
			attrs: { property: "og:image", content: "https://quickadd.obsidian.guide/img/quickadd-logo.png" },
		},
	],
});

// `## Heading {#custom-id}` anchors, kept from the Docusaurus site so inbound
// links keep working. Same processor as the theme's, plus heading attributes.
config.markdown = {
	processor: satteri({
		features: { headingAttributes: true },
		mdastPlugins: [renderMermaid],
		hastPlugins: [wrapTables],
	}),
};
// Some screen-recording GIFs exceed sharp's default pixel safety limit
// (frames x width x height). All images here are repo-authored.
config.image = {
	service: { entrypoint: "astro/assets/services/sharp", config: { limitInputPixels: false } },
};
config.integrations = [enforceExplicitSlugs(), ...(config.integrations ?? [])];
config.vite = { plugins: [packageCardContent()] };

export default defineConfig(config);
