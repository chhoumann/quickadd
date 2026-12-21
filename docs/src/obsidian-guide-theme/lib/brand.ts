/**
 * The obsidian.guide mark: a faceted shard drawn on a 20-unit grid. Shared by
 * the header logo (components/BrandMark.astro) and the favicon.
 */
export const shardOutline = 'M10 1.75 16.9 7.1 13.75 18.25H6.25L3.1 7.1Z';
export const shardFacets = 'M10 1.75 8.4 10.6 6.25 18.25M8.4 10.6 16.9 7.1M8.4 10.6 13.75 18.25M3.1 7.1 8.4 10.6';

export const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><style>path{stroke:#5e43f3}@media (prefers-color-scheme:dark){path{stroke:#a58bff}}</style><path d="${shardOutline}" fill="none" stroke-width="1.5" stroke-linejoin="round"/><path d="${shardFacets}" fill="none" stroke-width="1.1" stroke-linejoin="round" stroke-linecap="round" opacity=".7"/></svg>`;
