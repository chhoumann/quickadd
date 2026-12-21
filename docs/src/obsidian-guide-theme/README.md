# obsidian-guide-theme

The shared Starlight theme for every `<plugin>.obsidian.guide` docs site, plus the design tokens the `obsidian.guide` hub uses.

This directory in `chhoumann/obsidian-guide` is the only place to edit it.
Each docs site keeps a byte-identical copy at `docs/src/obsidian-guide-theme/`, because the plugin repos are public and have to build on Cloudflare Pages without access to this private repo.

## What a site gets

- Inter and JetBrains Mono, self-hosted through Fontsource. No font CDN, no cookies, no analytics.
- Light and dark themes with no flash on load. The choice is kept in `localStorage` under Starlight's `starlight-theme` key.
- A 56 px frosted top bar with `[Plugin Icon] <Site Title>` on the left, search in the center, and the `obsidian.guide` compass mark, GitHub, and theme switch on the right.
- Pagefind search in a custom dialog: opens instantly with <kbd>⌘K</kbd>, <kbd>Ctrl K</kbd>, or <kbd>/</kbd>, arrow keys to move, <kbd>Enter</kbd> to open, <kbd>Esc</kbd> to close. With an empty query it lists every page.
- Starlight Expressive Code blocks with a file name or language bar and a labelled copy button that doesn't change width.
- Build-time synchronous Mermaid diagram rendering via `pele` (` ```mermaid ` blocks compile to CSS-variable-themed inline SVG with zero client JS).
- A **Copy Markdown** button next to each page title, with a menu for the raw `.md`, `llms.txt`, and `llms-full.txt`. Below 72rem it moves to the end of the "On this page" bar as a compact **Copy**, so it never takes a row of its own.
- `/llms.txt`, `/llms-full.txt`, and `/<page>.md` for every page (`/index.md` for the home page), ordered like the sidebar. The build fails if a page is missing from the sidebar.
- Per-site icon and `/favicon.svg` (or custom raster favicon), wide tables that scroll inside a frame on phones, and V1 quiet-hairline asides and unboxed blockquotes.

## Layout

| Path | Contents |
| --- | --- |
| `config/createObsidianDocsConfig.ts` | `createObsidianDocsConfig(site)` returns the whole Astro config |
| `components/` | Starlight overrides (`Head`, `Header`, `SiteTitle`, `Search`, `ThemeSelect`, `PageTitle`, `MobileTableOfContents`, `MarkdownContent`, `Pagination`, `Footer`, `MobileMenuFooter`) and the parts they share (`CopyForLlm`, `ThemeToggle`, `BrandMark`, `OgIcon`) |
| `styles/` | `fonts.css`, `tokens.css`, `base.css`, `starlight-overrides.css`, `prose.css`, `code.css`, `mobile.css` |
| `lib/` | `llms.ts` (Markdown and llms.txt builders), `code-bar.ts` (Expressive Code plugin), `mermaid.ts` (build-time `pele` Sätteri mdast plugin), `wrap-tables.ts` (Sätteri hast plugin), `brand.ts` (canonical M3 compass + per-site icons & favicons) |
| `routes/` | Endpoints the config injects: `llms.txt`, `llms-full.txt`, `[...slug].md`, `favicon.svg` |
| `scripts/sync-theme.mjs` | Copies the kit into a site, or checks a copy for drift |
| `virtual.d.ts` | Types for `virtual:obsidian-guide/site` |
| `package.json` | The kit's dependencies, so `apps/tools` in this repo can install them. Not synced. |

The hub imports `styles/fonts.css`, `styles/tokens.css`, `styles/base.css`, `components/BrandMark.astro`, `components/ThemeToggle.astro`, and `components/OgIcon.astro`. Those files must not depend on Starlight.

## Add the theme to a plugin's docs

These steps assume the docs live in `docs/` and Cloudflare Pages builds with `docs/` as the root directory. Auralite (`chhoumann/auralite`, `docs/`) is the reference setup.

### 1. Copy the kit

From a checkout of this repo:

```sh
node packages/obsidian-guide-theme/scripts/sync-theme.mjs ../<plugin>/docs/src/obsidian-guide-theme
```

Commit the copy in the plugin repo. Never edit it there.

### 2. Dependencies

`docs/package.json`:

```json
{
	"type": "module",
	"scripts": {
		"dev": "astro dev",
		"build": "astro build",
		"check": "astro check"
	},
	"dependencies": {
		"@astrojs/markdown-satteri": "^0.4.10",
		"@astrojs/starlight": "^0.43.3",
		"@fontsource-variable/inter": "^5.3.2",
		"@fontsource-variable/jetbrains-mono": "^5.3.1",
		"astro": "^7.5.1",
		"pele": "^1.13.0"
	},
	"devDependencies": {
		"@astrojs/check": "^0.9.12",
		"typescript": "^6.0.3"
	}
}
```

Give `docs/` its own `pnpm-workspace.yaml` and lockfile. Copy Auralite's `docs/pnpm-workspace.yaml`, which carries the 7-day `minimumReleaseAge` and the two security overrides.

### 3. Astro config

`docs/astro.config.mjs` is the only file that describes the site:

```js
// @ts-check
import { defineConfig } from 'astro/config';
import { createObsidianDocsConfig } from './src/obsidian-guide-theme/config/createObsidianDocsConfig.ts';

export default defineConfig(
	createObsidianDocsConfig({
		name: 'QuickAdd',
		slug: 'quickadd',
		icon: { src: '/img/quickadd-icon.png' },
		tagline: 'One hotkey to log a line, create a note, or run a whole workflow.',
		repoUrl: 'https://github.com/chhoumann/quickadd',
		siteUrl: 'https://quickadd.obsidian.guide',
		editBaseUrl: 'https://github.com/chhoumann/quickadd/edit/master/docs/',
		sidebar: [
			{ label: 'Start here', items: ['index', 'getting-started'] },
			{ label: 'Choices', items: ['choices/template', 'choices/capture'] },
		],
		redirects: { '/old-path/': '/new-path/' },
	}),
);
```

`sidebar` items are page IDs: the file path under `src/content/docs/` without the extension.
`createObsidianDocsConfig` wires Starlight, the component overrides, the CSS, Expressive Code, the table wrapper, and the injected routes. Don't add a `starlight()` call of your own.

The site description shown in meta tags and `llms.txt` is `tagline`. Each page's `description` frontmatter becomes its summary in `llms.txt` and the quote under the title in its `.md`.

### 4. Content collection and TypeScript

`docs/src/content.config.ts`:

```ts
import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

export const collections = {
	docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
};
```

`docs/tsconfig.json`:

```json
{
	"extends": "astro/tsconfigs/strict",
	"include": [".astro/types.d.ts", "**/*"],
	"exclude": ["dist"]
}
```

### 5. Cloudflare Pages

`docs/wrangler.toml` sets `pages_build_output_dir = "dist"`. The Pages project keeps `docs` as its root directory and `pnpm run build` as its build command.

Put `_headers` and `_redirects` in `docs/public/`.

### 6. Remove what the theme replaces

Delete the site's own `llms.txt`, `llms-full.txt`, and `[...slug].md` endpoints, `starlight-llms-txt`, custom Header, Search, ThemeSelect, PageTitle, and Pagination overrides, Google Fonts links, and any custom CSS the tokens now cover. Keep page content and content-specific components.

## Check a site

From the site's `docs/` directory:

```sh
pnpm install --frozen-lockfile
pnpm run check   # astro check: 0 errors, 0 warnings, 0 hints
pnpm run build
```

Then, from this repo, confirm the copy has not drifted:

```sh
node packages/obsidian-guide-theme/scripts/sync-theme.mjs --check ../<plugin>/docs/src/obsidian-guide-theme
```

Before opening the PR, serve `docs/dist/` and check in a browser, in light and dark, at 1440 × 900 and 390 × 844:

- `/llms.txt`, `/llms-full.txt`, `/index.md`, and one `/<page>.md` return 200 with Markdown.
- <kbd>⌘K</kbd> opens search, a query returns results, <kbd>Esc</kbd> closes it.
- **Copy Markdown** copies the page and the button keeps its width.
- The theme switch survives a reload.
- On a phone-sized window, the menu opens and closes and nothing scrolls sideways.
- No console errors, no cookies, and no request leaves the site's own origin.

## Change the theme

1. Edit files here.
2. Run the sync script against each site and commit the copies.
3. Build each site and run the browser checks above.
