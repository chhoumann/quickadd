import type { satteri } from "@astrojs/markdown-satteri";

type HastPlugin = NonNullable<NonNullable<Parameters<typeof satteri>[0]>["hastPlugins"]>[number];

/** Gives every table cell its column's heading as `data-label`, for the stacked rows on phones (docs.css). */
export const labelCells = {
	name: "quickadd-label-cells",
	element: [
		{
			filter: ["table"],
			visit(table, ctx) {
				const rows = table.children
					.flatMap((part) => ("children" in part ? part.children : []))
					.map((row) => ("children" in row ? row.children.filter((cell) => cell.type === "element") : []))
					.filter((cells) => cells.length > 0);
				const labels = rows[0]?.map((cell) => ctx.textContent(cell)) ?? [];
				for (const cells of rows.slice(1)) {
					cells.forEach((cell, i) => ctx.setProperty(cell, "data-label", labels[i]));
				}
			},
		},
	],
} satisfies HastPlugin;
