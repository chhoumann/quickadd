import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import type { PromptProvider } from "../interactive/promptProvider";
import { ChoiceAbortError } from "../errors/ChoiceAbortError";
import { chooseFolder } from "./folderSelection";

const app = {
	vault: { adapter: { exists: vi.fn(async () => true) }, getAbstractFileByPath: () => ({}) },
} as unknown as App;

describe("chooseFolder driven by a connected client", () => {
	const suggester = vi.fn();
	const choose = () =>
		chooseFolder(app, ["Work", "Work/Sub"], {
			allowCreate: true,
			allowedRoots: ["Work"],
			executor: { promptProvider: { suggester } as unknown as PromptProvider } as never,
		});

	beforeEach(() => suggester.mockReset());

	it("asks again with the reason for as many different refused folders as the user tries", async () => {
		for (const answer of ["A", "B", "C", "D", "Work/New"]) suggester.mockResolvedValueOnce(answer);

		await expect(choose()).resolves.toBe("Work/New");
		expect(suggester).toHaveBeenCalledTimes(5);
		expect(suggester.mock.calls[0][2]).toBe("Choose a folder or type to create one");
		expect(suggester.mock.calls[1][2]).toMatch(/^Folder must be under: Work\. Choose a folder/);
	});

	it("ends the run when the client repeats a refused folder", async () => {
		suggester.mockResolvedValue("Elsewhere");

		const run = choose();
		await expect(run).rejects.toBeInstanceOf(ChoiceAbortError);
		await expect(run).rejects.toThrow(/must be under: Work/);
		expect(suggester).toHaveBeenCalledTimes(2);
	});

	it("names the reason for the folder that was repeated, not for the last one", async () => {
		for (const answer of ["Elsewhere", "Work/CON", "Elsewhere"]) suggester.mockResolvedValueOnce(answer);
		await expect(choose()).rejects.toThrow(/must be under: Work/);
	});
});
