import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import site from 'virtual:obsidian-guide/site';
import { llmsFullTxt, sidebarSections } from '../lib/llms';

export const GET: APIRoute = async () =>
	new Response(llmsFullTxt(site, sidebarSections(await getCollection('docs'), site)), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' },
	});
