import { describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import {
	executeCaptureCommitLifecycle,
	type CaptureCommitLifecycleHooks,
	type PreparedCapture,
} from "./captureLifecycle";

function createFile(path: string): TFile {
	const file = new TFile();
	file.path = path;
	file.name = path.split("/").pop() ?? path;
	file.basename = file.name.replace(/\.[^.]+$/, "");
	file.extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1) : "";
	return file;
}

function createHooks() {
	const events: string[] = [];
	const hooks: CaptureCommitLifecycleHooks = {
		onCommit: vi.fn(() => { events.push("onCommit"); }),
		onBeforeCommit: vi.fn(() => { events.push("onBeforeCommit"); }),
		onEmptyNoOp: vi.fn(() => { events.push("onEmptyNoOp"); }),
		onMarkerOnlyNoOp: vi.fn((_file, wasNewFile) => { events.push(`onMarkerOnlyNoOp:${wasNewFile}`); }),
		onCommitFailure: vi.fn(async (reason) => { events.push(`onCommitFailure:${reason}`); }),
		onFinish: vi.fn(async (_file, committed, meta) => {
			events.push(`onFinish:${committed.effect}:${committed.captureIsNoOp}:${meta.wasNewFile}:${meta.isCanvasTriggered}`);
		}),
	};
	return { hooks, events };
}

describe("executeCaptureCommitLifecycle", () => {
	it("handles empty pre-file no-op without committing or finishing", async () => {
		const { hooks, events } = createHooks();

		await executeCaptureCommitLifecycle({ kind: "empty" }, hooks);

		expect(events).toEqual(["onEmptyNoOp"]);
	});

	it("handles markerOnly on an existing target without marking commit", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Boards/Map.canvas");

		await executeCaptureCommitLifecycle({ kind: "markerOnly", file, wasNewFile: false }, hooks);

		expect(events).toEqual(["onMarkerOnlyNoOp:false"]);
		expect(hooks.onMarkerOnlyNoOp).toHaveBeenCalledWith(file, false);
	});

	it("marks commit before markerOnly no-op when a new file was created", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Inbox.md");

		await executeCaptureCommitLifecycle({ kind: "markerOnly", file, wasNewFile: true }, hooks);

		expect(events).toEqual(["onCommit", "onMarkerOnlyNoOp:true"]);
		expect(hooks.onMarkerOnlyNoOp).toHaveBeenCalledWith(file, true);
	});

	it("routes post-commit-stage markerOnly results to onMarkerOnlyNoOp without finishing", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Active.md");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: false,
			commit: vi.fn(async () => ({ kind: "markerOnly" as const })),
		};

		await executeCaptureCommitLifecycle(prepared, hooks);

		expect(events).toEqual(["onBeforeCommit", "onMarkerOnlyNoOp:false"]);
	});

	it("routes non-throwing commit failures to onCommitFailure without committing or finishing", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Active.md");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: false,
			commit: vi.fn(async () => ({ kind: "failed" as const, reason: "no active editor" })),
		};

		await executeCaptureCommitLifecycle(prepared, hooks);

		expect(events).toEqual(["onBeforeCommit", "onCommitFailure:no active editor"]);
	});

	it("marks commit idempotently and finishes committed captures with exact metadata", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Boards/Map.canvas");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: true,
			commit: vi.fn(async (markCommitted) => {
				markCommitted();
				markCommitted();
				return {
					kind: "committed" as const,
					effect: "changed" as const,
					captureIsNoOp: false,
					cursor: null,
					marked: false,
				};
			}),
		};

		await executeCaptureCommitLifecycle(prepared, hooks);

		expect(events).toEqual(["onBeforeCommit", "onCommit", "onFinish:changed:false:false:true"]);
		expect(hooks.onCommit).toHaveBeenCalledTimes(1);
	});

	it("guarantees onCommit runs before onFinish even if a commit adapter omits markCommitted()", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Note.md");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: true,
			isCanvasTriggered: false,
			commit: vi.fn(async () => ({
				kind: "committed" as const,
				effect: "created" as const,
				captureIsNoOp: true,
				cursor: null,
				marked: false,
			})),
		};

		await executeCaptureCommitLifecycle(prepared, hooks);

		expect(events).toEqual(["onBeforeCommit", "onCommit", "onFinish:created:true:true:false"]);
	});

	it("propagates errors thrown before commit without calling onCommit or onFinish", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Boards/Map.canvas");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: true,
			commit: vi.fn(async () => {
				throw new Error("disk full");
			}),
		};

		await expect(executeCaptureCommitLifecycle(prepared, hooks)).rejects.toThrow("disk full");
		expect(events).toEqual(["onBeforeCommit"]);
	});

	it("preserves committed state when an error is thrown after markCommitted()", async () => {
		const { hooks, events } = createHooks();
		const file = createFile("Note.md");
		const prepared: PreparedCapture = {
			kind: "ready",
			file,
			wasNewFile: false,
			isCanvasTriggered: false,
			commit: vi.fn(async (markCommitted) => {
				markCommitted();
				throw new Error("post-write hook failed");
			}),
		};

		await expect(executeCaptureCommitLifecycle(prepared, hooks)).rejects.toThrow("post-write hook failed");
		expect(events).toEqual(["onBeforeCommit", "onCommit"]);
	});
});
