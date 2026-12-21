import type { satteri } from '@astrojs/markdown-satteri';

type HastPlugin = NonNullable<NonNullable<Parameters<typeof satteri>[0]>['hastPlugins']>[number];

/**
 * Sätteri hast plugin: wraps every Markdown table in `<div class="og-table">`
 * so a wide table scrolls inside its frame instead of widening the page on
 * phones.
 */
export const wrapTables = {
	name: 'obsidian-guide-wrap-tables',
	element: [
		{
			filter: ['table'],
			visit(node, ctx) {
				ctx.wrapNode(node, { raw: '<div class="og-table"></div>' });
			},
		},
	],
} satisfies HastPlugin;
