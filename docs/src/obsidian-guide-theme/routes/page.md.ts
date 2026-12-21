import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { getCollection } from 'astro:content';
import { pageMarkdown } from '../lib/llms';

/** Raw Markdown for every docs page at `<page>.md`, and `/index.md` for the home page. */
export const getStaticPaths = (async () =>
	(await getCollection('docs'))
		.filter((entry) => entry.id !== '404')
		.map((entry) => ({ params: { slug: entry.id }, props: { entry } }))) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = ({ props }) =>
	new Response(pageMarkdown(props.entry), {
		headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
	});
