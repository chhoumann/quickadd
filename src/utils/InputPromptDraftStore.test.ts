import { beforeEach, describe, expect, it } from "vitest";
import { InputPromptDraftHandler } from "./InputPromptDraftHandler";
import { InputPromptDraftStore } from "./InputPromptDraftStore";

describe("InputPromptDraftStore execution scopes", () => {
	const store = InputPromptDraftStore.getInstance();
	const key = {
		kind: "single" as const,
		header: "Enter value",
		placeholder: "",
	};
	const draftKey = store.makeKey(key);
	const shouldPersist = () => true;

	beforeEach(() => {
		store.clearAll();
	});

	it("keeps every draft of the session", () => {
		const keys = Array.from({ length: 150 }, (_, i) => store.makeKey({ ...key, header: `Prompt ${i}` }));
		for (const draft of keys) store.set(draft, draft);
		expect(keys.filter((draft) => store.get(draft) !== draft)).toEqual([]);
	});

	it("forgets a restored draft when the prompt is cleared and cancelled", () => {
		store.set(draftKey, "half a thought");
		const handler = new InputPromptDraftHandler(key, shouldPersist);
		expect(handler.hydrate("")).toBe("half a thought");

		handler.markChanged();
		handler.persist("", false);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("forgets a restored draft when the prompt is set back to its default", () => {
		store.set(draftKey, "Urgent");
		const handler = new InputPromptDraftHandler(key, shouldPersist);
		expect(handler.hydrate("Normal")).toBe("Urgent");

		handler.markChanged();
		handler.persist("Normal", false);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("keeps a draft when the prompt is closed without edits", () => {
		store.set(draftKey, "half a thought");
		const handler = new InputPromptDraftHandler(key, shouldPersist);
		handler.hydrate("");

		handler.persist("half a thought", false);

		expect(store.get(draftKey)).toBe("half a thought");
	});

	it("keeps existing submit behavior outside an execution scope", () => {
		store.set(draftKey, "old draft");
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		handler.persist("submitted", true);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("keeps submitted drafts pending until the execution scope commits", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		const scope = store.beginExecutionScope();
		handler.persist("submitted", true);

		expect(store.get(draftKey)).toBe("submitted");

		store.commitExecutionScope(scope);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("preserves submitted drafts when the execution scope rolls back", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		const scope = store.beginExecutionScope();
		handler.persist("submitted", true);
		store.rollbackExecutionScope(scope);

		expect(store.get(draftKey)).toBe("submitted");
	});

	it("preserves submitted drafts when a swallowed failure marks the scope failed", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		const scope = store.beginExecutionScope();
		handler.persist("submitted", true);
		store.markExecutionScopeFailed();
		store.commitExecutionScope(scope);

		expect(store.get(draftKey)).toBe("submitted");
	});

	it("clears a nested choice's submitted draft when that choice completes, even if the outer run is cancelled", () => {
		// A Macro that re-runs a Capture until Escape (discussion #763).
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		const macro = store.beginExecutionScope();
		const firstCapture = store.beginExecutionScope();
		handler.persist("first entry", true);
		store.commitExecutionScope(firstCapture);

		expect(store.get(draftKey)).toBeUndefined();

		const cancelledCapture = store.beginExecutionScope();
		store.rollbackExecutionScope(cancelledCapture);
		store.rollbackExecutionScope(macro);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("keeps the enclosing run's drafts when a nested choice fails", () => {
		const outerPromptKey = { ...key, header: "Outer value" };
		const outerKey = store.makeKey(outerPromptKey);
		const outer = new InputPromptDraftHandler(outerPromptKey, shouldPersist);
		const nested = new InputPromptDraftHandler(key, shouldPersist);

		const outerScope = store.beginExecutionScope();
		outer.persist("outer answer", true);
		const nestedScope = store.beginExecutionScope();
		nested.persist("nested answer", true);
		store.rollbackExecutionScope(nestedScope);
		store.commitExecutionScope(outerScope);

		expect(store.get(outerKey)).toBe("outer answer");
		expect(store.get(draftKey)).toBe("nested answer");
	});

	it("keeps a later run's draft when an overlapping earlier run finishes first", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		const first = store.beginExecutionScope();
		const second = store.beginExecutionScope();
		handler.persist("second run answer", true);
		store.commitExecutionScope(first);
		store.rollbackExecutionScope(second);

		expect(store.get(draftKey)).toBe("second run answer");
	});

	describe("a prompt asked again in the same run (#1866)", () => {
		// A script that calls `inputPrompt("Idea")` in a loop: every call shares the
		// header-only key and runs in the Macro's one scope.
		function askAgain() {
			const macro = store.beginExecutionScope();
			new InputPromptDraftHandler(key, shouldPersist).persist("first idea", true);
			const again = new InputPromptDraftHandler(key, shouldPersist);
			return { again, opensWith: again.hydrate(""), macro };
		}

		it("opens with its own value, not the answer the run already submitted", () => {
			const { opensWith } = askAgain();

			expect(opensWith).toBe("");
		});

		it("keeps nothing when the run fails with the prompt left as it opened", () => {
			const { again, macro } = askAgain();
			again.persist("", false);
			store.rollbackExecutionScope(macro);

			expect(new InputPromptDraftHandler(key, shouldPersist).hydrate("")).toBe("");
		});

		it("keeps what was typed into it when the run fails", () => {
			const { again, macro } = askAgain();
			again.markChanged();
			again.persist("unsaved idea", false);
			store.rollbackExecutionScope(macro);

			expect(new InputPromptDraftHandler(key, shouldPersist).hydrate("")).toBe("unsaved idea");
		});

		it("keeps its submitted answer when the run fails after it", () => {
			const { again, macro } = askAgain();
			again.persist("second idea", true);
			store.rollbackExecutionScope(macro);

			expect(new InputPromptDraftHandler(key, shouldPersist).hydrate("")).toBe("second idea");
		});
	});

	it("does not resurrect unchanged defaults after cancellation before submit", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		expect(handler.hydrate("default")).toBe("default");
		handler.persist("default", false);

		expect(store.get(draftKey)).toBeUndefined();
	});

	it("keeps changed non-empty drafts after cancellation before submit", () => {
		const handler = new InputPromptDraftHandler(key, shouldPersist);

		expect(handler.hydrate("default")).toBe("default");
		handler.markChanged();
		handler.persist("changed", false);

		expect(store.get(draftKey)).toBe("changed");
	});
});

/**
 * Once prompts derive their title from what they are asking for (issue #1546),
 * the header stops discriminating one choice from another - "Note title" is the
 * same string for every Template choice. `scopeId` is what keeps their drafts
 * apart.
 */
describe("InputPromptDraftStore scope ids", () => {
	const store = InputPromptDraftStore.getInstance();
	const shouldPersist = () => true;
	const promptKey = (scopeId?: string) => ({
		kind: "single" as const,
		header: "Note title",
		placeholder: "Title for the new note",
		scopeId,
	});

	beforeEach(() => {
		store.clearAll();
	});

	it("does not let one choice's cancelled draft pre-fill another's prompt", () => {
		const bookChoice = new InputPromptDraftHandler(
			promptKey("choice-book"),
			shouldPersist,
		);
		bookChoice.hydrate("");
		bookChoice.markChanged();
		bookChoice.persist("Sapiens", false);

		const meetingChoice = new InputPromptDraftHandler(
			promptKey("choice-meeting"),
			shouldPersist,
		);

		expect(meetingChoice.hydrate("")).toBe("");
	});

	it("still restores the SAME choice's cancelled draft on a re-run", () => {
		const first = new InputPromptDraftHandler(
			promptKey("choice-book"),
			shouldPersist,
		);
		first.hydrate("");
		first.markChanged();
		first.persist("Sapiens", false);

		const rerun = new InputPromptDraftHandler(
			promptKey("choice-book"),
			shouldPersist,
		);

		expect(rerun.hydrate("")).toBe("Sapiens");
	});

	it("separates an included template's prompt from its parent's", () => {
		// {{TEMPLATE:...}} renders through its own formatter and raises its own
		// {{VALUE}} prompt in the same run.
		const parent = new InputPromptDraftHandler(
			promptKey("choice-meeting"),
			shouldPersist,
		);
		parent.hydrate("");
		parent.markChanged();
		parent.persist("Alice, Bob", false);

		const included = new InputPromptDraftHandler(
			promptKey("choice-meeting#Snippets/attendees.md"),
			shouldPersist,
		);

		expect(included.hydrate("")).toBe("");
	});
});
