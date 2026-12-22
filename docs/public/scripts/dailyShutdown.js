// Closes the day: counts the tasks in today's daily note, asks what moves to
// tomorrow, and leaves the answers for the steps that run next. The macro runs
// this file twice: the second time, dailyShutdown::markMoved marks the tasks
// that reached tomorrow's note.
// Docs: https://quickadd.obsidian.guide/docs/Examples/Macro_DailyShutdown
const OPEN_TASK = /^(\s*[-*+] )\[ \] +(\S.*?)[ \t]*$/;
const DONE_TASK = /^\s*[-*+] \[x\] /i;

module.exports = async function start(params) {
	const { app, quickAddApi, variables, abort } = params;

	const path = await dailyNotePath(params);
	const note = app.vault.getFileByPath(path);
	if (!note) abort(`There is no daily note at ${path} yet.`);

	const text = await app.vault.read(note);
	const done = text.split("\n").filter((line) => DONE_TASK.test(line)).length;
	const open = openTasks(text);

	const answers = await quickAddApi.requestInputs(
		[
			{ id: "highlight", label: "Best part of today", type: "text" },
			{ id: "energy", label: "Energy", type: "slider", defaultValue: "3", sliderConfig: { min: 1, max: 5 } },
			...(open.length === 0
				? []
				: [
						{
							id: "moving",
							label: "Move to tomorrow",
							type: "suggester",
							options: open,
							displayOptions: (task) => task.text,
							defaultValue: open,
							optional: true,
							suggesterConfig: { multiSelect: true, returnArray: true, allowCustomInput: false },
						},
					]),
		],
		{ title: "Shut down the day", description: `${done} done, ${open.length} still open` },
	);

	const moving = answers.moving ?? [];
	variables.today = path;
	variables.done = done;
	variables.moved = moving.length;
	variables.tasks = moving.map((task) => `- [ ] ${task.text}`).join("\n");
};

// Turns what moved into a plain bullet, so it isn't open in two notes and
// running the macro again doesn't move it twice. A Capture that fails doesn't
// stop the macro, so this first checks that the tasks are in tomorrow's note.
// "Move tasks to tomorrow" has Which day set to tomorrow, so {{DAILY}} is
// tomorrow's note here.
module.exports.markMoved = async function markMoved(params) {
	const { app, variables, abort } = params;

	const tomorrow = app.vault.getFileByPath(await dailyNotePath(params));
	const lines = tomorrow ? (await app.vault.read(tomorrow)).split(/\r?\n/) : [];
	if (!`\n${lines.join("\n")}\n`.includes(`\n${variables.tasks}\n`)) {
		abort("The tasks didn't reach tomorrow's note, so they are still open in today's.");
	}

	await app.vault.process(app.vault.getFileByPath(variables.today), (text) => {
		const lines = text.split("\n");
		for (const task of openTasks(text)) {
			if (variables.moving.some((moved) => moved.text === task.text && moved.nth === task.nth)) {
				lines[task.line] = `${task.bullet}${task.text} (moved to tomorrow)`;
			}
		}
		return lines.join("\n");
	});
};

async function dailyNotePath({ quickAddApi, obsidian }) {
	return `${obsidian.normalizePath(await quickAddApi.format("{{DAILY}}"))}.md`;
}

// `nth` tells tasks with the same text apart: 1 for the first, 2 for the second.
function openTasks(text) {
	const seen = new Map();
	return text.split("\n").flatMap((content, line) => {
		const match = OPEN_TASK.exec(content);
		if (!match) return [];
		const nth = (seen.get(match[2]) ?? 0) + 1;
		seen.set(match[2], nth);
		return [{ line, bullet: match[1], text: match[2], nth }];
	});
}
