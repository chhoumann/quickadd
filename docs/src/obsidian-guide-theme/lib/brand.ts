/**
 * Canonical brand marks and per-site icon/favicon resolution for obsidian.guide
 * docs spokes.
 *
 * - `hub` is the M3 Calibrated Compass mark used in the top-right header utility
 *   cluster to link back to https://obsidian.guide/.
 * - Plugin marks (`tools`, `auralite`, `metaedit`, `notetweet`, `podnotes`) give
 *   each docs spoke its own top-left mark and browser tab favicon.
 * - Spokes with a raster or custom public icon (such as QuickAdd's PNG) pass
 *   `icon: { src: '/img/quickadd-icon.png' }` in createObsidianDocsConfig().
 */

export type BrandIconKey = 'hub' | 'tools' | 'auralite' | 'metaedit' | 'notetweet' | 'podnotes';

export interface BrandSvgMark {
	viewBox: string;
	body: string;
	/** How the mark inherits color in header and favicon: accent, neutral ink, or raw full-color SVG. */
	tone: 'accent' | 'neutral' | 'raw';
}

export interface CustomSiteIcon {
	/** Public path to a raster or SVG icon asset, e.g. "/img/quickadd-icon.png". */
	src: string;
	/** Optional separate favicon public path; defaults to `src`. */
	favicon?: string;
	/** Optional accessible alt text; defaults to empty string because the title sits beside it. */
	alt?: string;
}

export type SiteIconConfig = BrandIconKey | CustomSiteIcon;

export type ResolvedSiteIcon =
	| { kind: 'mark'; key: BrandIconKey; mark: BrandSvgMark }
	| { kind: 'image'; src: string; favicon: string; alt: string };

export const brandMarks: Record<BrandIconKey, BrandSvgMark> = {
	hub: {
		viewBox: '0 0 20 20',
		tone: 'accent',
		body: [
			'<path d="M10 2.2A7.8 7.8 0 0 1 17.8 10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.45"/>',
			'<path d="M17.8 10A7.8 7.8 0 0 1 10 17.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
			'<path d="M10 17.8A7.8 7.8 0 0 1 2.2 10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.45"/>',
			'<path d="M2.2 10A7.8 7.8 0 0 1 10 2.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
			'<path d="M13.9 6.1L11.2 11.2L8.8 8.8L13.9 6.1Z" fill="currentColor"/>',
			'<path d="M6.1 13.9L8.8 8.8L11.2 11.2L6.1 13.9Z" fill="currentColor" fill-opacity="0.45"/>',
		].join(''),
	},
	tools: {
		viewBox: '0 0 20 20',
		tone: 'neutral',
		body: [
			'<path d="M5.5 2.5H14.5L18 6V14L14.5 17.5H5.5L2 14V6L5.5 2.5Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="miter"/>',
			'<path d="M6.4 7.5L9.4 10L6.4 12.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>',
			'<path d="M10.8 12.5H13.8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>',
		].join(''),
	},
	auralite: {
		viewBox: '0 0 20 20',
		tone: 'accent',
		body: [
			'<rect x="2.2" y="8" width="2.2" height="4" rx="1.1" fill="currentColor" fill-opacity="0.42"/>',
			'<rect x="5.6" y="5.4" width="2.2" height="9.2" rx="1.1" fill="currentColor" fill-opacity="0.72"/>',
			'<rect x="8.9" y="2.4" width="2.2" height="15.2" rx="1.1" fill="currentColor"/>',
			'<rect x="12.2" y="5.4" width="2.2" height="9.2" rx="1.1" fill="currentColor" fill-opacity="0.72"/>',
			'<rect x="15.6" y="8" width="2.2" height="4" rx="1.1" fill="currentColor" fill-opacity="0.42"/>',
		].join(''),
	},
	metaedit: {
		viewBox: '0 0 20 20',
		tone: 'accent',
		body: [
			'<rect x="2.5" y="3.5" width="4.5" height="2.6" rx="1.2" fill="currentColor"/>',
			'<rect x="8.8" y="3.5" width="8.7" height="2.6" rx="1.2" fill="currentColor" fill-opacity="0.34"/>',
			'<rect x="2.5" y="8.7" width="4.5" height="2.6" rx="1.2" fill="currentColor"/>',
			'<rect x="8.8" y="8.7" width="6.2" height="2.6" rx="1.2" fill="currentColor" fill-opacity="0.34"/>',
			'<rect x="2.5" y="13.9" width="4.5" height="2.6" rx="1.2" fill="currentColor" fill-opacity="0.55"/>',
			'<path d="M10.2 16.5L15.6 11.1L17.6 13.1L12.2 18.5H10.2V16.5Z" fill="currentColor"/>',
		].join(''),
	},
	notetweet: {
		viewBox: '0 0 20 20',
		tone: 'accent',
		body: [
			'<path d="M17.5 3.1L2.6 8.9L8.2 11.4L17.5 3.1Z" fill="currentColor"/>',
			'<path d="M17.5 3.1L11.6 17.5L8.2 11.4L17.5 3.1Z" fill="currentColor" fill-opacity="0.48"/>',
			'<rect x="3" y="14.2" width="4.2" height="2.2" rx="1.1" fill="currentColor" fill-opacity="0.35"/>',
		].join(''),
	},
	podnotes: {
		viewBox: '0 0 64 64',
		tone: 'raw',
		body: [
			'<rect width="64" height="64" rx="14" fill="#1d1b2e"/>',
			'<g fill="#8b7bf7">',
			'<rect x="12" y="24" width="4" height="16" rx="2"/>',
			'<rect x="20" y="16" width="4" height="32" rx="2"/>',
			'<rect x="40" y="20" width="4" height="24" rx="2"/>',
			'<rect x="48" y="24" width="4" height="16" rx="2"/>',
			'</g>',
			'<rect x="28" y="16" width="8" height="36" rx="4" fill="#fff"/>',
			'<circle cx="32" cy="16" r="8" fill="#f5c84c"/>',
		].join(''),
	},
};

export function isBrandIconKey(value: string): value is BrandIconKey {
	return Object.prototype.hasOwnProperty.call(brandMarks, value);
}

export function resolveSiteIcon(site: { slug: string; icon?: SiteIconConfig }): ResolvedSiteIcon {
	if (typeof site.icon === 'object' && site.icon !== null) {
		return {
			kind: 'image',
			src: site.icon.src,
			favicon: site.icon.favicon ?? site.icon.src,
			alt: site.icon.alt ?? '',
		};
	}
	if (typeof site.icon === 'string' && isBrandIconKey(site.icon)) {
		return { kind: 'mark', key: site.icon, mark: brandMarks[site.icon] };
	}
	if (isBrandIconKey(site.slug)) {
		return { kind: 'mark', key: site.slug, mark: brandMarks[site.slug] };
	}
	return { kind: 'mark', key: 'hub', mark: brandMarks.hub };
}

export function renderFaviconSvg(key: BrandIconKey): string {
	const mark = brandMarks[key];
	if (mark.tone === 'raw') {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.viewBox}">${mark.body}</svg>`;
	}
	const [light, dark] = mark.tone === 'neutral' ? ['#111113', '#f3f3f5'] : ['#5e43f3', '#a58bff'];
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.viewBox}" fill="none"><style>svg{color:${light}}@media (prefers-color-scheme:dark){svg{color:${dark}}}</style>${mark.body}</svg>`;
}
