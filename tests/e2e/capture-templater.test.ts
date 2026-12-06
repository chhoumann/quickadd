import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CaptureChoice } from "../../src/types/choices/CaptureChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness, seedVaultFile } from "./e2eVault";
import { insertText, POLL_OPTS } from "./uiHelpers";

describe.runIf(process.env.OBSIDIAN_E2E_TEMPLATER === "1")("Capture with real Templater", () => {
	const getContext = createQuickAddE2EHarness("capture-templater");

	beforeAll(async () => {
		expect(await getContext().obsidian.dev.evalJson(`(() => {
			const plugin = app.plugins.plugins["templater-obsidian"];
			return Boolean(
				plugin?.manifest?.id === "templater-obsidian" &&
				typeof plugin.templater?.parse_template === "function" &&
				plugin.editor_handler,
			);
		})()`)).toBe(true);
	});

	beforeEach(async () => {
		await getContext().obsidian.dev.evalJson(`(() => {
			const plugin = app.plugins.plugins["templater-obsidian"];
			window.__qaCaptureTemplater = {
				settings: structuredClone(plugin.settings),
				local: app.loadLocalStorage("templater-local-settings"),
				execCount: 0,
				hookCalls: [],
			};
			plugin.settings.auto_jump_to_cursor = true;
			plugin.settings.trigger_on_file_creation_mode = "none";
			app.saveLocalStorage("templater-local-settings", {
				...window.__qaCaptureTemplater.local,
				trigger_on_file_creation: false,
			});
			return true;
		})()`);
	});

	afterEach(async () => {
		const { obsidian, sandbox } = getContext();
		await obsidian.dev.evalJsonAsync(`(async () => {
			const probe = window.__qaCaptureTemplater;
			try {
				for (const leaf of app.workspace.getLeavesOfType("markdown")) {
					if (leaf.view.file?.path.startsWith(${JSON.stringify(sandbox.path(""))})) {
						await leaf.view.save();
						leaf.detach();
					}
				}
			} finally {
				if (probe) {
					app.plugins.plugins["templater-obsidian"].settings = probe.settings;
					app.saveLocalStorage("templater-local-settings", probe.local ?? null);
					delete window.__qaCaptureTemplater;
				}
			}
			return true;
		})()`);
	});

	async function save(choice: IChoice) {
		const { plugin } = getContext();
		await plugin.data<{ choices: IChoice[] }>().patch(data => { data.choices.push(choice); });
		await plugin.reload({ waitUntilReady: true });
	}

	async function open(path: string) {
		await getContext().obsidian.dev.evalJsonAsync(`(async () => {
			const leaf = app.workspace.getLeaf(false);
			await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(path)}), { state: { mode: "source" } });
			app.workspace.setActiveLeaf(leaf, { focus: true });
			leaf.view.editor.setCursor({ line: 0, ch: 0 });
			leaf.view.editor.focus();
			return true;
		})()`);
	}

	async function read(path: string) {
		return getContext().obsidian.dev.evalJsonAsync<string>(`(async () => {
			const file = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
			return file ? app.vault.read(file) : "";
		})()`);
	}

	async function editorState(path: string) {
		return getContext().obsidian.dev.evalJsonAsync<{
			content: string;
			editor: string;
			tail: string;
		}>(`(async () => {
			const file = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
			const editor = app.workspace.activeLeaf?.view?.editor;
			return {
				content: file ? await app.vault.read(file) : "",
				editor: editor?.getValue() ?? "",
				tail: editor ? editor.getValue().slice(editor.posToOffset(editor.getCursor())) : "",
			};
		})()`);
	}

	it.each(["bottom", "insertAfter"] as const)(
		"does not paste raw Templater tags when a %s capture produces empty output",
		async (mode) => {
			const { obsidian, sandbox } = getContext();
			const choice = new CaptureChoice(`Empty exec ${mode}`);
			choice.onePageInput = "never";
			const path = await seedVaultFile(obsidian, sandbox, `empty-${mode}-${choice.id}.md`, "# Note\n## Log\n");
			choice.captureToActiveFile = false;
			choice.captureTo = path;
			choice.format = {
				enabled: true,
				format: "<%* window.__qaCaptureTemplater.execCount += 1; %>",
			};
			if (mode === "bottom") {
				choice.prepend = true;
			} else {
				choice.insertAfter.enabled = true;
				choice.insertAfter.after = "## Log";
			}
			await save(choice);

			await obsidian.execJson("quickadd:run", { id: choice.id });

			expect(await read(path)).toBe("# Note\n## Log\n");
			expect(await obsidian.dev.evalJson("window.__qaCaptureTemplater.execCount")).toBe(1);
		},
	);

	it("runs Templater on Property Capture for existing and new notes while keeping user values literal", async () => {
		const { obsidian, sandbox } = getContext();
		const existingChoice = new CaptureChoice("Prop templater existing");
		existingChoice.onePageInput = "never";
		const existingPath = await seedVaultFile(obsidian, sandbox, `prop-existing-${existingChoice.id}.md`, "---\n---\nBody\n");
		existingChoice.captureToActiveFile = false;
		existingChoice.captureTo = existingPath;
		existingChoice.propertyCapture = {
			property: { kind: "named", format: "summary" },
			action: "set",
			createIfMissing: true,
			sort: "none",
		};
		existingChoice.format = {
			enabled: true,
			format: "<% tp.file.title %>|{{VALUE:note}}",
		};

		const templatePath = await seedVaultFile(
			obsidian,
			sandbox,
			`prop-tpl-${existingChoice.id}.md`,
			"---\norigin: <% tp.file.title %>\n---\nTemplate body\n",
		);
		const createdChoice = new CaptureChoice("Prop templater new");
		createdChoice.onePageInput = "never";
		const createdPath = sandbox.path(`prop-new-${createdChoice.id}.md`);
		createdChoice.captureToActiveFile = false;
		createdChoice.captureTo = createdPath;
		createdChoice.createFileIfItDoesntExist = {
			enabled: true,
			createWithTemplate: true,
			template: templatePath,
		};
		createdChoice.propertyCapture = {
			property: { kind: "named", format: "captured" },
			action: "set",
			createIfMissing: true,
			sort: "none",
		};
		createdChoice.format = {
			enabled: true,
			format: "<%* window.__qaCaptureTemplater.execCount += 1; tR += tp.file.title; %>",
		};

		await save(existingChoice);
		await save(createdChoice);

		await obsidian.execJson("quickadd:run", {
			id: existingChoice.id,
			"value-note": "<% tp.date.now() %>",
		});
		await obsidian.execJson("quickadd:run", { id: createdChoice.id });

		const existingBasename = `prop-existing-${existingChoice.id}`;
		const createdBasename = `prop-new-${createdChoice.id}`;
		expect(await read(existingPath)).toContain(`summary: ${existingBasename}|<% tp.date.now() %>`);
		const createdContent = await read(createdPath);
		expect(createdContent).toContain(`origin: ${createdBasename}`);
		expect(createdContent).toContain(`captured: ${createdBasename}`);
		expect(await obsidian.dev.evalJson("window.__qaCaptureTemplater.execCount")).toBe(1);
	});

	it.each(["cursor", "bottom"] as const)(
		"consumes tp.file.cursor() on an active-file %s capture with openFile disabled",
		async (position) => {
			const { obsidian, sandbox } = getContext();
			const choice = new CaptureChoice(`Cursor ${position}`);
			choice.onePageInput = "never";
			choice.captureToActiveFile = true;
			choice.openFile = false;
			choice.activeFileWritePosition = position;
			choice.format = { enabled: true, format: "Before<% tp.file.cursor() %>After" };
			const path = await seedVaultFile(obsidian, sandbox, `tp-cursor-${position}-${choice.id}.md`, "Existing\n");
			await save(choice);
			await open(path);

			await obsidian.execJson("quickadd:run", { id: choice.id });

			const expected = position === "cursor" ? "BeforeAfterExisting\n" : "Existing\nBeforeAfter";
			const expectedTail = position === "cursor" ? "AfterExisting\n" : "After";
			await expect.poll(() => editorState(path), POLL_OPTS).toMatchObject({
				editor: expected,
				tail: expectedTail,
			});
			expect((await editorState(path)).editor).not.toContain("tp.file.cursor");
			await insertText(obsidian, "MID");
			await expect.poll(async () => (await editorState(path)).editor, POLL_OPTS).toBe(
				position === "cursor" ? "BeforeMIDAfterExisting\n" : "Existing\nBeforeMIDAfter",
			);
		},
	);

	it.each(["cursor", "bottom", "property"] as const)(
		"fires tp.hooks.on_all_templates_executed once after %s capture commits and tears down",
		async (position) => {
			const { obsidian, sandbox } = getContext();
			const choice = new CaptureChoice(`Hook ${position}`);
			choice.onePageInput = "never";
			choice.captureToActiveFile = true;
			choice.openFile = false;
			if (position === "property") {
				choice.propertyCapture = {
					property: { kind: "named", format: "status" },
					action: "set",
					createIfMissing: true,
					sort: "none",
				};
			} else {
				choice.activeFileWritePosition = position;
			}
			choice.format = {
				enabled: true,
				format: `<%*
tp.hooks.on_all_templates_executed(async () => {
	const text = await app.vault.read(tp.file.find_tfile(tp.file.path(true)));
	window.__qaCaptureTemplater.hookCalls.push(text);
});
tR += "HOOKED";
%>`,
			};
			const path = await seedVaultFile(obsidian, sandbox, `tp-hook-${position}-${choice.id}.md`, "Seed\n");
			await save(choice);
			await open(path);

			await obsidian.execJson("quickadd:run", { id: choice.id });

			await expect.poll(
				() => obsidian.dev.evalJson<string[]>("window.__qaCaptureTemplater.hookCalls"),
				POLL_OPTS,
			).toHaveLength(1);
			const calls = await obsidian.dev.evalJson<string[]>("window.__qaCaptureTemplater.hookCalls");
			expect(calls[0]).toContain("HOOKED");

			// Re-triggering the workspace event later must not re-fire the torn-down hook.
			await obsidian.dev.evalJsonAsync(`(async () => {
				app.workspace.trigger("templater:all-templates-executed");
				await new Promise(resolve => setTimeout(resolve, 25));
				return true;
			})()`);
			expect(await obsidian.dev.evalJson<string[]>("window.__qaCaptureTemplater.hookCalls")).toHaveLength(1);
		},
	);
});
