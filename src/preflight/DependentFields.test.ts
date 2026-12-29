import { describe, expect, it, vi } from "vitest";
import { DependentFields } from "./DependentFields";
import type { FieldRequirement } from "./fieldRequirements";

const picker = (folder: string): FieldRequirement => ({
	id: "role", label: "role", type: "field-suggest",
	dependsOn: { ids: ["team"], resolve: async () => ({ id: "role", label: "role", type: "field-suggest", fieldSpecifier: folder }) },
});

describe("DependentFields", () => {
	it("reads a field again when another step's definition takes its place", async () => {
		const team: FieldRequirement = { id: "team", label: "team", type: "text" };
		let role = picker("A");
		const dependents = new DependentFields({ fields: () => [team, role], answers: () => new Map([["team", "x"]]), show: vi.fn() });
		dependents.refresh();
		await dependents.settling;
		expect(dependents.current(role)?.fieldSpecifier).toBe("A");

		role = picker("B");
		dependents.refresh();
		await dependents.settling;
		expect(dependents.current(role)?.fieldSpecifier).toBe("B");
	});
});
