// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { App } from "obsidian";
import type QuickAdd from "../../main";
import { setQuickAddInstance } from "../../quickAddInstance";
import type { InputPromptSuggest, InputPromptSuggestion } from "../../types/inputPrompt";
import { readInputPromptContext } from "../inputPromptContext";
import { tagSuggestions } from "./tagSuggestions";
import { TagIndex } from "../../utils/vaultIndex/TagIndex";

type ResolvedCb = () => void;

function makeApp(
	tags: Record<string, number>,
	resolvedCbs: ResolvedCb[],
): App {
	return {
		metadataCache: {
			getTags: vi.fn(() => tags),
			on: vi.fn((event: string, cb: ResolvedCb) => {
				if (event === "resolved") resolvedCbs.push(cb);
				return {} as never;
			}),
			offref: vi.fn(),
		},
		workspace: { on: vi.fn(() => ({})) },
		vault: { on: vi.fn(() => ({})) },
	} as unknown as App;
}

/** The tags a source offers at the end of `value`. */
function ask(source: InputPromptSuggest, value: string): string[] {
	const input = document.createElement("input");
	input.value = value;
	input.setSelectionRange(value.length, value.length);
	const rows = (source(readInputPromptContext(input)) ?? []) as InputPromptSuggestion[];
	return rows.map(({ label }) => label);
}

describe("tagSuggestions shares one tag index across prompts (no per-prompt listener leak)", () => {
	let app: App;
	let resolvedCbs: ResolvedCb[];
	let registerEvent: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		TagIndex.destroyInstance();
		resolvedCbs = [];
		app = makeApp({ "#a": 1, "#bb": 2, "#ccc": 3 }, resolvedCbs);
		registerEvent = vi.fn((ref) => ref);
		setQuickAddInstance({ registerEvent } as unknown as QuickAdd);
	});

	const openPrompt = () => tagSuggestions(app);

	it("registers exactly one metadataCache 'resolved' listener for many prompts", () => {
		for (let i = 0; i < 5; i++) openPrompt();

		const resolvedRegistrations = (
			app.metadataCache.on as ReturnType<typeof vi.fn>
		).mock.calls.filter(([event]) => event === "resolved");

		// Old per-instance code registered one listener per prompt (5); the shared
		// index registers exactly one, plugin-lifetime, for the whole session.
		expect(resolvedRegistrations).toHaveLength(1);
		expect(registerEvent).toHaveBeenCalledTimes(1);
	});

	it("a single 'resolved' event triggers exactly one rebuild, not one per prompt", () => {
		for (let i = 0; i < 4; i++) openPrompt();

		const getTags = (
			app.metadataCache as unknown as { getTags: ReturnType<typeof vi.fn> }
		).getTags;
		getTags.mockClear();

		// Simulate the metadataCache dispatching 'resolved' to ALL its registered
		// listeners (what Obsidian does on startup/edit/sync). Old code amplified
		// this into one refreshTagIndex() per leaked instance.
		for (const cb of resolvedCbs) cb();

		expect(getTags).toHaveBeenCalledTimes(1);
	});

	it("reflects new tags on the next prompt open without a 'resolved' event", () => {
		openPrompt(); // builds the shared index from the initial tags

		// The vault gains a tag, but no 'resolved' event has fired yet.
		(
			app.metadataCache as unknown as { getTags: ReturnType<typeof vi.fn> }
		).getTags.mockReturnValue({ "#a": 1, "#bb": 2, "#ccc": 3, "#fresh": 1 });

		// Opening a new prompt refreshes the shared index, so it sees the new tag
		// immediately - matching the old per-prompt freshness without the leak.
		expect(ask(openPrompt(), "#fre")).toContain("#fresh");
	});
});

describe("tagSuggestions", () => {
	beforeEach(() => {
		TagIndex.destroyInstance();
		setQuickAddInstance({
			registerEvent: vi.fn((ref) => ref),
		} as unknown as QuickAdd);
	});

	const offer = (tags: Record<string, number>, value: string) => ask(tagSuggestions(makeApp(tags, [])), value);

	it("surfaces matching #-prefixed tags and excludes non-matches", () => {
		// Real Obsidian tags carry the leading '#'; the query has it
		// stripped, so matching runs through the Fuse path (verified live too).
		const out = offer({ "#alpha": 1, "#alpine": 1, "#beta": 1 }, "#alp");

		expect(out).toContain("#alpha");
		expect(out).toContain("#alpine");
		expect(out).not.toContain("#beta");
	});

	it("offers every tag with the typed prefix", () => {
		const tags = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`#project/${i}`, 1]));
		expect(new Set(offer(tags, "#proj"))).toEqual(new Set(Object.keys(tags)));
	});

	it("returns nothing when the cursor is inside a wikilink", () => {
		const value = "[[Note#tag";
		expect(offer({ "#tag": 1 }, value)).toEqual([]);
	});

	it("still rejects a heading hash inside an unclosed wiki-link after a closed one", () => {
		const value = "See [[Done]] then [[Open#ta";
		expect(offer({ "#tag": 1 }, value)).toEqual([]);
	});

	it("still suggests tags after a completed wiki-link", () => {
		const value = "See [[Target Note]] then #pro";
		const out = offer({
			"#priority/high": 1,
			"#project": 1,
			"#other": 1,
		}, value);
		expect(out).toContain("#priority/high");
		expect(out).toContain("#project");
		expect(out).not.toContain("#other");
	});
});
