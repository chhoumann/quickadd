import type { CollectionEntry } from 'astro:content';
import type { ObsidianDocsSite } from '../config/createObsidianDocsConfig';

type Doc = CollectionEntry<'docs'>;

export interface DocsSection {
	label: string;
	pages: Doc[];
}

/** Canonical HTML URL of a docs page. */
export function pageUrl(site: ObsidianDocsSite, id: string): string {
	return id === 'index' || id === '' ? `${site.siteUrl}/` : `${site.siteUrl}/${id}/`;
}

/**
 * Site-relative path of a page's raw Markdown twin. The home page is `/index.md`;
 * Starlight's route data gives it the id `''`, the content collection `'index'`.
 */
export function markdownPath(id: string): string {
	return `/${id || 'index'}.md`;
}

/** A docs page as clean Markdown: title, summary, then the source body. */
export function pageMarkdown(entry: Doc): string {
	const { title, description } = entry.data;
	const summary = description ? `\n\n> ${description}` : '';
	return `# ${title}${summary}\n\n${(entry.body ?? '').trim()}\n`;
}

/**
 * Docs pages grouped and ordered as in the sidebar. Throws when a page is
 * missing from the sidebar or a sidebar slug has no page, so the LLM files
 * can never silently drift from the navigation.
 */
export function sidebarSections(docs: Doc[], site: ObsidianDocsSite): DocsSection[] {
	const unplaced = new Map(docs.filter((doc) => doc.id !== '404').map((doc) => [doc.id, doc]));
	const take = (slug: string): Doc => {
		const entry = unplaced.get(slug);
		if (!entry) throw new Error(`Sidebar slug "${slug}" has no docs page, or appears twice`);
		unplaced.delete(slug);
		return entry;
	};
	const sections = site.sidebar.map((group) => ({
		label: group.label,
		pages: group.items.map((slug) => take(slug)),
	}));
	if (unplaced.size > 0) {
		throw new Error(`Docs pages missing from the sidebar: ${[...unplaced.keys()].join(', ')}`);
	}
	return sections;
}

/** The llms.txt index (https://llmstxt.org). */
export function llmsTxt(site: ObsidianDocsSite, sections: DocsSection[]): string {
	const lines = [
		`# ${site.name}`,
		'',
		`> ${site.tagline}`,
		'',
		`Docs: ${site.siteUrl}/`,
		`Source: ${site.repoUrl}`,
		`Full text in one file: ${site.siteUrl}/llms-full.txt`,
		'',
		'Each link below is the raw Markdown of a page. Its HTML version is listed after it.',
	];
	for (const { label, pages } of sections) {
		lines.push('', `## ${label}`, '');
		for (const page of pages) {
			const summary = page.data.description ? `: ${page.data.description}` : '';
			lines.push(
				`- [${page.data.title}](${site.siteUrl}${markdownPath(page.id)})${summary} (HTML: ${pageUrl(site, page.id)})`,
			);
		}
	}
	return `${lines.join('\n')}\n`;
}

/** Every docs page as Markdown, in sidebar order, in one file. */
export function llmsFullTxt(site: ObsidianDocsSite, sections: DocsSection[]): string {
	const header = `# ${site.name} documentation\n\n> ${site.tagline}\n\nSource: ${site.siteUrl}/\n`;
	const pages = sections.flatMap(({ pages }) =>
		pages.map((page) => `<!-- ${pageUrl(site, page.id)} -->\n\n${pageMarkdown(page)}`),
	);
	return [header, ...pages].join('\n---\n\n');
}
