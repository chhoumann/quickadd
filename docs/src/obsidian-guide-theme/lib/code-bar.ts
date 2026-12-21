import { definePlugin } from '@astrojs/starlight/expressive-code';
import { h } from '@astrojs/starlight/expressive-code/hast';

const languageLabels: Record<string, string> = {
	bash: 'Terminal',
	sh: 'Terminal',
	shell: 'Terminal',
	shellscript: 'Terminal',
	zsh: 'Terminal',
	powershell: 'PowerShell',
	js: 'JavaScript',
	javascript: 'JavaScript',
	mjs: 'JavaScript',
	ts: 'TypeScript',
	typescript: 'TypeScript',
	json: 'JSON',
	jsonc: 'JSON',
	md: 'Markdown',
	markdown: 'Markdown',
	yaml: 'YAML',
	yml: 'YAML',
	toml: 'TOML',
	css: 'CSS',
	html: 'HTML',
	astro: 'Astro',
	txt: 'Text',
	text: 'Text',
	plaintext: 'Text',
};

const icon = (className: string, d: string) =>
	h(
		'svg',
		{
			class: className,
			viewBox: '0 0 16 16',
			fill: 'none',
			stroke: 'currentColor',
			'stroke-width': '1.5',
			'stroke-linecap': 'round',
			'stroke-linejoin': 'round',
			'aria-hidden': 'true',
		},
		[h('path', { d })],
	);

/**
 * Replaces Expressive Code's frame header with one bar per block: the file
 * name (or language) on the left and a labelled copy button on the right.
 * Rendered at build time, so the layout is final before any script runs.
 */
export function codeBar() {
	return definePlugin({
		name: 'obsidian-guide-code-bar',
		hooks: {
			postprocessRenderedBlock: ({ codeBlock, renderData }) => {
				const title = typeof codeBlock.props.title === 'string' ? codeBlock.props.title : '';
				const label = title || languageLabels[codeBlock.language] || codeBlock.language;
				const bar = h('div', { class: 'og-code-bar', 'data-pagefind-ignore': '' }, [
					h('span', { class: 'og-code-label' }, label),
					h(
						'button',
						{
							type: 'button',
							class: 'og-code-copy',
							'data-code': codeBlock.code,
						},
						[
							icon('og-icon-copy', 'M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z'),
							icon('og-icon-done', 'M3 8.5 6.25 11.5 13 4.5'),
							h('span', { class: 'og-swap' }, [
								h('span', 'Copy'),
								h('span', 'Copied'),
							]),
						],
					),
				]);
				renderData.blockAst.children.unshift(bar);
			},
		},
	});
}
