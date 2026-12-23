import { expect, it } from "vitest";
import type ICaptureChoice from "../../src/types/choices/ICaptureChoice";
import { createCaptureChoice } from "../../src/types/choices/createChoice";
import type IChoice from "../../src/types/choices/IChoice";
import { createQuickAddE2EHarness } from "./e2eVault";
import { insertText, jsLiteral, POLL_OPTS, pressKey } from "./uiHelpers";

// #2351: `|tz:` shows {{DATE}} and {{TIME}} in a named zone, whatever zone the
// machine is in. The expected text comes from the test's own clock and Node's
// Intl, never from QuickAdd.
const getContext = createQuickAddE2EHarness("date-timezone");

const FORMAT = "{{DATE:YYYY-MM-DD HH:mm Z|tz:UTC}} {{TIME:HH:mm z|tz:America/New_York}} local {{TIME:Z}}";
const FORMAT_INPUTS = jsLiteral(".captureChoiceBuilder .qa-field textarea");

async function setTimezone(timezoneId: string) {
	const reply = await getContext().obsidian.execText("dev:cdp", {
		method: "Emulation.setTimezoneOverride",
		params: JSON.stringify({ timezoneId }),
	});
	if (!reply.startsWith("{")) throw new Error(`dev:cdp setTimezoneOverride failed: ${reply}`);
}

function partsIn(timeZone: string, instant: Date) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			timeZoneName: "short",
		}).formatToParts(instant).map((part) => [part.type, part.value]),
	);
	const offset = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
		.formatToParts(instant).find((part) => part.type === "timeZoneName")?.value.replace("GMT", "") || "+00:00";
	return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, name: parts.timeZoneName, offset };
}

function expectedLine(instant: Date, machineZone: string) {
	const iso = instant.toISOString();
	const newYork = partsIn("America/New_York", instant);
	return `${iso.slice(0, 10)} ${iso.slice(11, 16)} +00:00 ${newYork.time} ${newYork.name} local ${partsIn(machineZone, instant).offset}`;
}

async function runChoice(choice: ICaptureChoice) {
	await getContext().obsidian.dev.evalJson(
		`(app.commands.executeCommandById(${jsLiteral(`quickadd:choice:${choice.id}`)}), true)`,
	);
}

const readFile = (path: string) => getContext().obsidian.dev.evalJsonAsync<string | null>(`(async () => {
	const file = app.vault.getAbstractFileByPath(${jsLiteral(path)});
	return file ? await app.vault.read(file) : null;
})()`);

const noticeTexts = () => getContext().obsidian.dev.evalJson<string[]>(
	`[...document.querySelectorAll(".notice")].map((notice) => notice.textContent ?? "")`,
);

it("captures into a Tokyo-dated note with UTC and New York times, in any machine zone", async () => {
	const { obsidian, plugin, sandbox } = getContext();
	const folder = sandbox.path("Timezone");
	const capture = createCaptureChoice("Time zone capture");
	capture.command = true;
	capture.captureTo = `${folder}/{{DATE|tz:Asia/Tokyo}}.md`;
	capture.createFileIfItDoesntExist = { enabled: true, createWithTemplate: false, template: "" };
	capture.format = { enabled: true, format: `${FORMAT}\n` };
	capture.prepend = true; // write to the bottom, so the lines keep run order
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [capture];
	});
	await plugin.reload({ waitUntilReady: true });

	// The note is named for Tokyo's date when the run happens, which can change
	// between runs, so lines are read from every date a run could have used.
	const tokyoDates = new Set<string>();
	const capturedLines = async () => {
		const texts = await Promise.all([...tokyoDates].sort().map((date) => readFile(`${folder}/${date}.md`)));
		return texts.flatMap((text) => text?.trimEnd().split("\n") ?? []);
	};

	const runs: Array<{ zone: string; before: Date; after: Date }> = [];
	try {
		for (const zone of ["Europe/Copenhagen", "America/Los_Angeles"]) {
			await setTimezone(zone);
			// The override reached the page: its clock reads the emulated zone.
			expect(await obsidian.dev.evalJson<string>("Intl.DateTimeFormat().resolvedOptions().timeZone")).toBe(zone);
			const before = new Date();
			tokyoDates.add(partsIn("Asia/Tokyo", before).date);
			await runChoice(capture);
			await expect.poll(async () => {
				tokyoDates.add(partsIn("Asia/Tokyo", new Date()).date);
				return (await capturedLines()).length;
			}, POLL_OPTS).toBe(runs.length + 1);
			runs.push({ zone, before, after: new Date() });
		}
	} finally {
		await setTimezone("");
	}

	const lines = await capturedLines();
	expect(lines).toHaveLength(runs.length);
	runs.forEach(({ zone, before, after }, index) => {
		// The run happened between `before` and `after`, which may straddle a
		// minute, so either side's text is right. Each line is checked only
		// against its own run, never against the other run's minute.
		const expected = [expectedLine(before, zone), expectedLine(after, zone)];
		expect(lines[index]).toBe(expected.find((line) => line === lines[index]) ?? expected[0]);
	});
	expect(await obsidian.dev.runtimeErrors()).toEqual([]);
});

it("stops with a notice and writes nothing for an unknown zone", async () => {
	const { plugin, sandbox } = getContext();
	const target = sandbox.path("Timezone", "Unknown zone.md");
	const capture = createCaptureChoice("Unknown time zone capture");
	capture.command = true;
	capture.captureTo = target;
	capture.createFileIfItDoesntExist = { enabled: true, createWithTemplate: false, template: "" };
	capture.format = { enabled: true, format: "{{DATE:YYYY-MM-DD|tz:Mars/Olympus}}\n" };
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices = [capture];
	});
	await plugin.reload({ waitUntilReady: true });

	await runChoice(capture);
	await expect.poll(noticeTexts, POLL_OPTS).toContainEqual(
		expect.stringContaining('Unknown time zone "Mars/Olympus". Use UTC, an offset like -05:00, or an IANA zone like America/New_York.'),
	);
	expect(await readFile(target)).toBeNull();
});

it("previews the zone, completes |tz: from a list, and explains a bad zone in the builder", async () => {
	const { obsidian, plugin } = getContext();
	const choice = createCaptureChoice("Time zone builder");
	// Builder autosave can outlive the harness's data restore, so never rely on
	// the name alone to find this run's choice.
	choice.name = `Time zone builder ${choice.id}`;
	choice.format = { enabled: true, format: "" };
	await plugin.data<{ choices: IChoice[] }>().patch((data) => {
		data.choices.push(choice);
	});
	await plugin.reload({ waitUntilReady: true });

	const visibleRows = () => obsidian.dev.evalJson<Array<[string, string]>>(`(() =>
		[...document.querySelectorAll(".suggestion-container .qa-format-suggestion")]
			.filter((row) => row.getClientRects().length > 0)
			.map((row) => [
				row.querySelector(".qa-format-suggestion-token")?.textContent ?? "",
				row.querySelector(".qa-format-suggestion-description")?.textContent ?? "",
			])
	)()`);
	const preview = () => obsidian.dev.evalJson<{ value: string; issues: string[] }>(`(() => {
		const format = [...document.querySelectorAll(${FORMAT_INPUTS})].find((el) => el.getClientRects().length > 0);
		const after = (selector) => [...document.querySelectorAll(".captureChoiceBuilder " + selector)]
			.filter((el) => format && (format.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
		return {
			value: after(".qa-preview-value")[0]?.textContent ?? "",
			issues: after(".qa-preview-issue").map((issue) => issue.textContent ?? ""),
		};
	})()`);
	const type = async (text: string) => {
		for (const char of text) await insertText(obsidian, char);
	};

	await obsidian.dev.evalJson(`(() => { app.setting.open(); app.setting.openTabById("quickadd"); return true; })()`);
	try {
		const configure = jsLiteral(`[aria-label="Configure ${choice.name}"]`);
		await expect.poll(() => obsidian.dev.evalJson(`(() => {
			const button = [...document.querySelectorAll(${configure})].find((b) => b.getClientRects().length > 0);
			button?.click();
			return Boolean(button);
		})()`), POLL_OPTS).toBe(true);
		await expect.poll(() => obsidian.dev.evalJson(`(() => {
			const input = [...document.querySelectorAll(${FORMAT_INPUTS})].find((el) => el.getClientRects().length > 0);
			input?.focus();
			return document.activeElement === input;
		})()`), POLL_OPTS).toBe(true);

		await type("{{DATE:YYYY-MM-DD HH:mm|tz:");
		await expect.poll(async () => (await visibleRows()).slice(0, 1), POLL_OPTS).toEqual([["UTC", "UTC+00:00"]]);
		await type("tokyo");
		await expect.poll(async () => (await visibleRows())[0], POLL_OPTS).toEqual(["Asia/Tokyo", "UTC+09:00"]);
		await pressKey(obsidian, "Enter");
		await type("}}");

		// The preview's clock is now, so compare with the minute it was read in.
		await expect.poll(async () => {
			const { value, issues } = await preview();
			const tokyo = partsIn("Asia/Tokyo", new Date());
			return { matchesTokyoNow: value === `${tokyo.date} ${tokyo.time}`, value, issues };
		}, POLL_OPTS).toMatchObject({ matchesTokyoNow: true, issues: [] });

		await type(" {{TIME|tz:Mars/Olympus}}");
		await expect.poll(async () => (await preview()).issues, POLL_OPTS).toEqual([
			expect.stringContaining('Unknown time zone "Mars/Olympus"'),
		]);
	} finally {
		await obsidian.dev.evalJson(`(() => { app.setting?.close?.(); return true; })()`);
		await expect.poll(() => obsidian.dev.evalJson(`(() =>
			[...document.querySelectorAll(".captureChoiceBuilder")]
				.filter((builder) => builder.getClientRects().length > 0).length
		)()`), POLL_OPTS).toBe(0);
	}
	expect(await obsidian.dev.runtimeErrors()).toEqual([]);
});
