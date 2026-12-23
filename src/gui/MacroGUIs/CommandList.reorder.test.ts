// @vitest-environment jsdom
import { makeProps } from "../../../tests/helpers/settings/commands";
import { describe, expect, it } from "vitest";
import { flushSync } from "svelte";

import { mountComponent } from "../svelte/mountComponent";
import CommandList from "./CommandList.svelte";
import { createObsidianCommand, createWaitCommand } from "../../types/macros/createCommand";
import type { ICommand } from "../../types/macros/commands";

const makeCommands = (): ICommand[] => [
	createObsidianCommand("Alpha", "a"),
	createWaitCommand(100),
	createObsidianCommand("Gamma", "g"),
];


describe("CommandList", () => {
	it("renders every command without vanishing", () => {
		const target = document.createElement("div");
		document.body.appendChild(target);

		const handle = mountComponent(target, CommandList, makeProps(makeCommands()));
		flushSync();

		expect(target.querySelectorAll(".quickAddCommandListItem")).toHaveLength(3);

		handle.destroy();
		target.remove();
	});

	it("re-renders when the host pushes a new commands array (updateCommandList bridge replacement)", () => {
		const target = document.createElement("div");
		document.body.appendChild(target);

		const props = makeProps(makeCommands());
		const handle = mountComponent(target, CommandList, props);
		flushSync();
		expect(target.querySelectorAll(".quickAddCommandListItem")).toHaveLength(3);

		// Host adds a command by mutating the reactive $state props bag.
		props.commands = [...props.commands, createObsidianCommand("Delta", "d")];
		flushSync();
		expect(target.querySelectorAll(".quickAddCommandListItem")).toHaveLength(4);

		handle.destroy();
		target.remove();
	});
});
