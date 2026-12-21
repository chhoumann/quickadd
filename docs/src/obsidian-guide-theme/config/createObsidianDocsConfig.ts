import { fileURLToPath } from 'node:url';
import { satteri } from '@astrojs/markdown-satteri';
import starlight from '@astrojs/starlight';
import type { StarlightUserConfig } from '@astrojs/starlight/types';
import type { AstroIntegration, AstroUserConfig } from 'astro';
import { resolveSiteIcon, type SiteIconConfig } from '../lib/brand';
import { codeBar } from '../lib/code-bar';
import { renderMermaid } from '../lib/mermaid';
import { wrapTables } from '../lib/wrap-tables';

/** Everything a docs spoke has to say about itself. */
export interface ObsidianDocsSite {
	/** Display name, e.g. "Auralite". */
	name: string;
	/** Optional compact title shown in the top-left header; defaults to `name`. */
	shortName?: string;
	/** Subdomain identifier, e.g. "auralite" for auralite.obsidian.guide. */
	slug: string;
	/** Per-site icon and favicon: a built-in brand key or a custom public asset path. Defaults to matching `slug` or the hub mark. */
	icon?: SiteIconConfig;
	/** One sentence. Used for meta descriptions and llms.txt. */
	tagline: string;
	repoUrl: string;
	/** Production origin without a trailing slash. */
	siteUrl: string;
	/** Base for "Edit page" links, e.g. `${repoUrl}/edit/master/docs/`. */
	editBaseUrl?: string;
	/** Sidebar groups of page slugs. Also orders llms.txt and llms-full.txt. */
	sidebar: { label: string; items: string[] }[];
	/** Old URL to new URL, for paths that moved. */
	redirects?: Record<string, string>;
	/** Extra tags for <head>, e.g. a script that maps old #fragments to new pages. */
	head?: StarlightUserConfig['head'];
}

const kit = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

const styles = [
	'styles/fonts.css',
	'styles/tokens.css',
	'styles/base.css',
	'styles/starlight-overrides.css',
	'styles/prose.css',
	'styles/code.css',
	'styles/mobile.css',
].map(kit);

const components = Object.fromEntries(
	[
		'Head',
		'Header',
		'SiteTitle',
		'Search',
		'ThemeSelect',
		'PageTitle',
		'MobileTableOfContents',
		'MarkdownContent',
		'Pagination',
		'Footer',
		'MobileMenuFooter',
	].map((name) => [name, kit(`components/${name}.astro`)]),
);

type VitePlugin = NonNullable<NonNullable<AstroUserConfig['vite']>['plugins']>[number];

/** Exposes the spoke's site config to the theme's components as `virtual:obsidian-guide/site`. */
function siteModule(site: ObsidianDocsSite): VitePlugin {
	const id = 'virtual:obsidian-guide/site';
	return {
		name: 'obsidian-guide-site',
		resolveId: (source: string) => (source === id ? `\0${id}` : undefined),
		load: (source: string) =>
			source === `\0${id}` ? `export default ${JSON.stringify(site)};` : undefined,
	};
}

/** Adds /llms.txt, /llms-full.txt, /<page>.md, and /favicon.svg (when using a built-in mark). */
function obsidianGuide(site: ObsidianDocsSite, injectFaviconRoute: boolean): AstroIntegration {
	return {
		name: 'obsidian-guide-theme',
		hooks: {
			'astro:config:setup': ({ injectRoute, updateConfig }) => {
				const routes: [string, string][] = [
					['/llms.txt', 'llms.txt.ts'],
					['/llms-full.txt', 'llms-full.txt.ts'],
					['/[...slug].md', 'page.md.ts'],
				];
				if (injectFaviconRoute) {
					routes.push(['/favicon.svg', 'favicon.svg.ts']);
				}
				for (const [pattern, file] of routes) {
					injectRoute({ pattern, entrypoint: kit(`routes/${file}`), prerender: true });
				}
				updateConfig({ vite: { plugins: [siteModule(site)] } });
			},
		},
	};
}

/** The full Astro config for an obsidian.guide docs spoke. */
export function createObsidianDocsConfig(site: ObsidianDocsSite): AstroUserConfig {
	const resolvedIcon = resolveSiteIcon(site);
	const favicon = resolvedIcon.kind === 'image' ? resolvedIcon.favicon : '/favicon.svg';

	return {
		site: site.siteUrl,
		redirects: site.redirects,
		markdown: { processor: satteri({ mdastPlugins: [renderMermaid], hastPlugins: [wrapTables] }) },
		integrations: [
			starlight({
				title: site.name,
				description: site.tagline,
				favicon,
				social: [{ icon: 'github', label: 'GitHub', href: site.repoUrl }],
				editLink: site.editBaseUrl ? { baseUrl: site.editBaseUrl } : {},
				sidebar: site.sidebar,
				head: site.head ?? [],
				customCss: styles,
				components,
				expressiveCode: {
					themes: ['github-dark-default', 'github-light-default'],
					plugins: [codeBar()],
					frames: { showCopyToClipboardButton: false, extractFileNameFromCode: false },
					defaultProps: { wrap: false },
					styleOverrides: {
						borderRadius: '10px',
						borderWidth: '0px',
						codeBackground: 'var(--og-well)',
						codeFontFamily: 'var(--og-font-mono)',
						codeFontSize: '0.8125rem',
						codeLineHeight: '1.7',
						codePaddingBlock: '0.875rem',
						codePaddingInline: '1rem',
						uiFontFamily: 'var(--og-font-sans)',
						focusBorder: 'var(--og-accent)',
						frames: {
							frameBoxShadowCssValue: 'none',
							editorBackground: 'var(--og-well)',
							terminalBackground: 'var(--og-well)',
						},
					},
				},
			}),
			obsidianGuide(site, resolvedIcon.kind === 'mark'),
		],
	};
}
