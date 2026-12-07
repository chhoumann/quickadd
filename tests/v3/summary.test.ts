import { describe, expect, it } from "vitest";
import { migrateChoice } from "../../src/v3/migrate";
import type { Action, ActionNode, Step } from "../../src/v3/model";
import { describeStepLine, describeStepsLine, render, summarize } from "../../src/v3/summary";
import { CaptureChoice } from "../../src/types/choices/CaptureChoice";
import { FIXTURE } from "./fixture";
import { packageChoices } from "./packages";

/** The steps a fresh choice of this type migrates to. */
function migratedSteps(_type: "Capture"): Step[] {
	const { node } = migrateChoice(Object.assign(new CaptureChoice("Inbox"), { captureTo: "Inbox.md" }));
	if (node.kind !== "action") throw new Error("expected an action");
	return node.steps;
}

describe("a step row's line", () => {
	const inbox = migratedSteps("Capture");

	it("says what an action run in place does, without repeating its name", () => {
		const row: Step = { type: "inlineAction", id: "i", node: { kind: "action", id: "n", name: "Log it", steps: inbox, show: { command: false } } };
		expect(describeStepsLine([row])).toBe(describeStepsLine(inbox));
		expect(describeStepsLine([row])).not.toContain("Log it");
	});

	it("names an action that has no steps yet, with nothing in brackets", () => {
		const row: Step = { type: "inlineAction", id: "i", node: { kind: "action", id: "n", name: "Empty", steps: [], show: { command: false } } };
		expect(describeStepsLine([row])).toBe("Runs 'Empty'");
	});
});

describe("summary line", () => {
	it("renders placeholders as short names", () => {
		expect(render("{{DATE:YYYY-MM-DD}} {{VALUE:Meeting|optional}} {{VALUE}} {{TIME}} {{VDATE:due,YYYY}} {{DAILY}}"))
			.toBe("{date} {Meeting} {value} {time} {due} today's daily note");
	});

	const action = (steps: Step[]): Action => ({ kind: "action", id: "a", name: "A", steps, show: { command: false } });

	it("says an action without steps has none yet", () => {
		expect(summarize(action([]))).toBe("No steps yet");
	});

	it("names the script, or says a script when none is picked yet", () => {
		const script = (path: string): Step => ({ type: "runScript", id: "s", path, settings: {} });
		expect(summarize(action([script("Scripts/clip.js::run")]))).toBe("Runs clip.js::run");
		expect(summarize(action([script("")]))).toBe("Runs a script");
	});

	const wait = (id: string, time = 100): Step => ({ type: "wait", id, time });
	const inline = (name: string, steps: Step[]): Step =>
		({ type: "inlineAction", id: `i-${name}`, node: { ...action(steps), id: `n-${name}`, name } });
	const add: Step = migratedSteps("Capture")[0];

	it("names up to four steps in full", () => {
		expect(summarize(action([wait("a"), wait("b", 200), wait("c", 300), wait("d", 400)])))
			.toBe("Waits 100 ms, waits 200 ms, waits 300 ms, waits 400 ms");
	});

	it("names the first three steps of a longer sequence and counts the rest", () => {
		const steps = [wait("a"), wait("b", 200), wait("c", 300), wait("d", 400), wait("e", 500)];
		expect(summarize(action(steps))).toBe("Waits 100 ms, waits 200 ms, waits 300 ms and 2 more steps");
		expect(summarize(action([...steps, wait("f", 600)]))).toBe("Waits 100 ms, waits 200 ms, waits 300 ms and 3 more steps");
	});

	it("says what an action run in place does when it is the only step", () => {
		expect(summarize(action([inline("Log it", [add])]))).toBe("Runs 'Log it' (adds a line at the top of Inbox)");
	});

	it("names an action run in place by its name alone among other steps", () => {
		expect(summarize(action([inline("Log it", [add]), wait("w")]))).toBe("Runs 'Log it', waits 100 ms");
	});

	it("says what one step does as a line of its own", () => {
		expect(describeStepLine({ type: "open", id: "o", note: "{{NOTE}}", location: "tab", direction: "vertical", mode: "default", focus: true }))
			.toBe("Opens it");
		expect(describeStepLine({ type: "runScript", id: "s", path: "", settings: {} })).toBe("Runs a script");
	});

	it("says where and how a Link it step puts the link", () => {
		const link = (insert?: Extract<Step, { type: "link" }>["insert"], copyToClipboard?: boolean) =>
			describeStepLine({ type: "link", id: "l", link: "{{NOTE}}", insert, copyToClipboard });
		const here = { requireActiveFile: false, destination: { type: "activeFile" } } as const;

		expect(link({ ...here, placement: "newLine" })).toBe("Links it on a new line here");
		expect(link({ ...here, placement: "replaceSelection" })).toBe("Links it at the cursor here");
		expect(link({ ...here, placement: "endOfLine", linkType: "embed" })).toBe("Embeds it at the end of the line here");
		expect(link({ ...here, placement: "inFrontmatter", frontmatterProperty: "related" })).toBe("Links it in the related property here");
		// A specified note gets the link on a line at its bottom, whatever the placement says.
		expect(link({ ...here, placement: "inFrontmatter", linkType: "embed", destination: { type: "specifiedFile", path: "Projects.md" } }))
			.toBe("Links it at the bottom of Projects");
		expect(link(undefined, true)).toBe("Copies its link");
		expect(link({ ...here, placement: "newLine" }, true)).toBe("Links it on a new line here and copies its link");
	});

	it("matches the reviewed lines for every package and fixture action", async () => {
		const sources = [
			...packageChoices()
				// A folder's children are also package entries of their own.
				.filter(({ choice }, index, all) => all.findIndex((other) => other.choice.id === choice.id) === index)
				.map(({ pkg, choice }) => ({ source: pkg, node: migrateChoice(choice).node })),
			...FIXTURE.map((choice) => ({ source: "fixture", node: migrateChoice(choice).node })),
		];
		const names = new Map<string, string>();
		const lines: string[] = [];
		const index = (node: ActionNode) => {
			names.set(node.id, node.name);
			if (node.kind === "folder") node.items.forEach(index);
		};
		sources.forEach(({ node }) => index(node));
		const visit = (source: string, node: ActionNode, parents: string[]) => {
			const path = [...parents, node.name].join(" / ");
			if (node.kind === "folder") node.items.forEach((item) => visit(source, item, [...parents, node.name]));
			else lines.push(`${source} | ${path}\n    ${summarize(node, (id) => names.get(id))}`);
		};
		sources.forEach(({ source, node }) => visit(source, node, []));
		await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./summary-lines.txt");
	});
});
