import type { satteri } from '@astrojs/markdown-satteri';
import { render } from 'pele';

type MdastPlugin = NonNullable<NonNullable<Parameters<typeof satteri>[0]>['mdastPlugins']>[number];

export type MermaidRenderResult =
	| { ok: true; svg: string }
	| { ok: false; error: string };

/**
 * Synchronously renders a Mermaid diagram to inline CSS-variable-themed SVG
 * via obsidianmd/pele (zero client JS, zero external network requests).
 */
export function renderMermaidSvg(source: string): MermaidRenderResult {
	const trimmed = source.trim();
	if (!trimmed) {
		return { ok: false, error: 'Empty Mermaid diagram' };
	}
	try {
		const { svg } = render(trimmed);
		return { ok: true, svg };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/**
 * Sätteri mdast plugin: compiles fenced ```mermaid blocks at build time via
 * pele into `<figure class="og-mermaid not-content">...</figure>` across both
 * Markdown and MDX before Expressive Code runs. Non-empty invalid diagrams
 * throw loudly so broken diagrams never silently ship as raw code fences.
 */
export const renderMermaid = {
	name: 'obsidian-guide-mermaid',
	code(node, ctx) {
		if (node.lang?.toLowerCase() !== 'mermaid') return;

		const source = (node.value ?? '').trim();
		if (!source) return;

		const result = renderMermaidSvg(source);
		if (!result.ok) {
			const location = ctx.fileURL ? ` in ${ctx.fileURL.pathname}` : '';
			throw new Error(`Failed to render Mermaid diagram with pele${location}: ${result.error}`);
		}

		ctx.replaceNode(node, {
			raw: `<figure class="og-mermaid not-content">${result.svg}</figure>`,
			mdxExpressions: false,
		});
	},
} satisfies MdastPlugin;
