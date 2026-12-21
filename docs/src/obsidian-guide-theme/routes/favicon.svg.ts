import type { APIRoute } from 'astro';
import site from 'virtual:obsidian-guide/site';
import { renderFaviconSvg, resolveSiteIcon } from '../lib/brand';

export const GET: APIRoute = () => {
	const icon = resolveSiteIcon(site);
	if (icon.kind !== 'mark') {
		throw new Error(`favicon.svg route should only be injected for built-in mark icons, got image "${icon.src}"`);
	}
	return new Response(renderFaviconSvg(icon.key), { headers: { 'Content-Type': 'image/svg+xml' } });
};
