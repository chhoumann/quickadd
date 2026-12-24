# QuickAdd docs

The docs site (https://quickadd.obsidian.guide), built with [Astro Starlight](https://starlight.astro.build/) and the shared `obsidian.guide` theme.

## Layout

- `src/content/docs/docs/` - the documentation pages (markdown). Each page sets
  `slug:` explicitly to keep its historical URL, so renaming a file does not
  change its URL. If you do change a slug, add a 301 in `public/_redirects`.
- `src/pages/index.astro` - the landing page. Its four playable workflows are
  described in `src/landing/demos.ts`; their frames in `public/img/home/` are
  captures of the packages in `packages/`, one light and one dark per step:
  960x560 CSS px in a desktop window, and 390 wide in Obsidian's phone layout
  (`m-*`).
- `src/components/ExamplesIndex.astro` - lays out the examples overview from the
  list in its Markdown, plus each example's `level:` frontmatter and package.
- `src/styles/docs.css` - QuickAdd's colors, title font, and content width on
  top of the shared theme. `astro.config.mjs` inlines it.
- `src/styles/font-fallbacks.css` - local fonts sized like Archivo, so titles do
  not rewrap when it arrives. Used by the docs and the landing page; re-measure
  the sizes if Archivo changes. Body fonts use `font-display: optional` instead
  (`astro.config.mjs`), so they never swap in late.
- `readme/` - pictures for the repository's `README.md`. The dark `<source>`
  there needs an absolute URL, because Obsidian's plugin browser only resolves
  relative paths on `<img>`. It is pinned to a commit so it also works on a
  branch; after changing `hero-dark.svg`, update the commit in `README.md`.
- `astro.config.mjs` - the site config, including the sidebar. It calls
  `createObsidianDocsConfig()` from the theme, then turns on Sätteri's
  `headingAttributes` for the `## Heading {#custom-id}` anchors. Every page
  must be in the sidebar, or the build fails. Sidebar labels are page titles.
- `src/obsidian-guide-theme/` - the shared theme, copied from
  `chhoumann/obsidian-guide` (`packages/obsidian-guide-theme`). Never edit it
  here: change it there and re-run its `scripts/sync-theme.mjs` against this
  directory.
- `src/components/` - the "Get this workflow" package card, rendered above
  pages that set `package:` in their frontmatter.
- Screenshots ship as `name-light.png` and `name-dark.png`, embedded one after
  the other. The site shows the one that matches its theme.
- `public/` - static assets served as-is (`img/`, downloadable example
  `scripts/`, `_redirects`, `_headers`).

## Commands

```sh
pnpm install
pnpm dev      # local dev server
pnpm check    # astro check
pnpm build    # production build into dist/
pnpm preview  # serve the production build
python3 scripts/check-links.py  # verify internal links/anchors in dist/
```

## LLM and agent surface

Built artifacts for AI tooling, all served from the same deployment:

- `/llms.txt` and `/llms-full.txt` - llms.txt-standard index and full text,
  in sidebar order (from the theme).
- `<page-url>.md` - every docs page as raw markdown
  (e.g. `/docs/FormatSyntax.md`); the "Copy Markdown" menu uses these.
- `/docs-index.json` - machine-readable page manifest (slug, title,
  description, headings, text).
- `/mcp` - an MCP server (Streamable HTTP, stateless; `functions/mcp.ts` runs
  as a Cloudflare Pages Function) exposing `search_quickadd_docs` and
  `get_quickadd_doc`. Point any MCP client at
  `https://quickadd.obsidian.guide/mcp`.

## Deployment

Cloudflare Pages (GitHub integration) builds this directory and publishes
`dist/`, as set in `wrangler.toml`. Build watch paths are set to `docs/*`, so only pushes that touch
`docs/` trigger a build; `src`-only commits, release PRs, and dependency bumps
produce no Cloudflare check at all. Pull requests that change docs get preview
deployments, except on `dependabot/*` and `release-run/*` branches.

The "Cloudflare Pages" check is informational and not required for merge. The
account runs one build at a time, so a build can sit at "Build in progress"
while an earlier one runs or is queued; a normal build takes about two
minutes. Cloudflare does not update its PR comment after the PR is closed, so a
comment still reading "Build in progress" on a merged PR is expected.

The required "Docs" check in GitHub CI (`.github/workflows/ci.yml`) builds the
site the same way on every PR (`.node-version`, frozen lockfile) and runs
`scripts/check-links.py`, so a broken docs build is caught before merge, even
on branches Cloudflare does not preview.

Docs are single-version: pages go live when they land on `master`. When
documenting a feature that has not shipped in a plugin release yet, add an
`_Introduced in QuickAdd X.Y.Z._` line at the section (see AGENTS.md).

Release-note screenshots: commit new ones under `public/img/release-X.Y.Z/`,
then reference them in the GitHub release body via SHA-pinned
`raw.githubusercontent.com` URLs. Once the release is published, the folder
can be deleted from HEAD - the pinned URLs resolve from git history forever
(that is why no historical release folders live here).
