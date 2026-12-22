// Closes the day: counts the tasks in today's daily note, asks what moves to
// tomorrow, and leaves the answers for the Capture steps that run next.
// Docs: https://quickadd.obsidian.guide/docs/Examples/Macro_DailyShutdown
const OPEN_TASK = /^(\s*[-*+] )\[ \] (.+)$/;
const DONE_TASK = /^\s*[-*+] \[x\] /i;

module.exports = async function start(params) {
	const { app, quickAddApi, variables, obsidian, abort } = params;

	const path = obsidian.normalizePath(await quickAddApi.format("{{DAILY}}"));
	const note = app.vault.getAbstractFileByPath(path) ?? app.vault.getAbstractFileByPath(`${path}.md`);
	if (!(note instanceof obsidian.TFile)) abort(`There is no daily note at ${path} yet.`);

	const lines = (await app.vault.read(note)).split("\n");
	const done = lines.filter((line) => DONE_TASK.test(line)).length;
	const open = lines.map((line) => OPEN_TASK.exec(line)?.[2].trim()).filter(Boolean);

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
							defaultValue: open,
							optional: true,
							suggesterConfig: { multiSelect: true, returnArray: true, allowCustomInput: false },
						},
					]),
		],
		{ title: "Shut down the day", description: `${done} done, ${open.length} still open` },
	);

	const moving = answers.moving ?? [];
	variables.done = done;
	variables.moved = moving.length;
	variables.tasks = moving.map((task) => `- [ ] ${task}`).join("\n");

	// Turn what moved into a plain bullet, so it isn't open in two notes and
	// running the macro again doesn't move it twice.
	await app.vault.process(note, (text) =>
		text
			.split("\n")
			.map((line) => {
				const task = OPEN_TASK.exec(line);
				return task && moving.includes(task[2].trim()) ? `${task[1]}${task[2]} (moved to tomorrow)` : line;
			})
			.join("\n"),
	);
};
