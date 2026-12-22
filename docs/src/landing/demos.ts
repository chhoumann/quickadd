/**
 * The four workflows the landing page plays. Every frame in
 * `public/img/home/<demo>-<step>-<theme>.webp` is an unretouched capture of
 * QuickAdd running in Obsidian, 960x640 CSS px at 2x, of the package named here.
 */
export type NodeKind = "you" | "capture" | "template" | "script" | "if" | "open";

export interface DemoStep {
	id: string;
	title: string;
	text: string;
	alt: string;
	/** What phones see: left, top, and width of a 1.2:1 crop, in CSS px of the capture. */
	focus: [number, number, number];
}

export interface Demo {
	id: string;
	level: string;
	tab: string;
	title: string;
	summary: string;
	package: string;
	href: string;
	steps: DemoStep[];
	/** What runs, in order. `branch` steps only run when the condition holds. */
	runs: { kind: NodeKind; label: string; detail: string; branch?: boolean }[];
}

export const demos: Demo[] = [
	{
		id: "inbox",
		level: "Simple",
		tab: "Catch a thought",
		title: "Catch a thought without losing your place",
		summary: "One line, timestamped, at the end of your inbox note.",
		package: "inbox-capture",
		href: "/docs/Examples/Capture_QuickInbox/",
		steps: [
			{
				id: "type",
				title: "Press your hotkey and type",
				text: "The prompt opens over whatever you are working on.",
				alt: "Obsidian with a project note open and QuickAdd's Quick capture prompt over it. The target is Inbox.md and the entry reads Ask the framer about non-reflective glass.",
				focus: [180, 80, 600],
			},
			{
				id: "back",
				title: "Press Enter, keep working",
				text: "Your cursor is back where it was. A notice says where the line went.",
				alt: "The same project note with the cursor still in it and a notice reading Captured to bottom of Inbox.",
				focus: [400, 0, 560],
			},
			{
				id: "done",
				title: "Find it in your inbox",
				text: "Every thought sits on its own line with the date and time you had it.",
				alt: "Inbox.md with four timestamped lines. The last one reads 2026-11-11 14:32 Ask the framer about non-reflective glass.",
				focus: [215, 60, 560],
			},
		],
		runs: [
			{ kind: "you", label: "You type", detail: "one line" },
			{ kind: "capture", label: "Capture", detail: "adds it to Inbox.md" },
		],
	},
	{
		id: "meeting",
		level: "Medium",
		tab: "Start a meeting note",
		title: "Start a meeting note in one answer",
		summary: "Named, dated, filed, and ready to type in.",
		package: "meeting-notes",
		href: "/docs/Examples/Template_MeetingNotes/",
		steps: [
			{
				id: "pick",
				title: "Open the QuickAdd menu",
				text: "Everything you have set up is here. Type a few letters to filter.",
				alt: "QuickAdd's menu over a daily note, listing Quick capture, New meeting, Add project update, Add book note, Shut down the day, and a Daily note folder.",
				focus: [140, 70, 680],
			},
			{
				id: "type",
				title: "Name the meeting",
				text: "One answer fills in both the file name and the heading.",
				alt: "QuickAdd's prompt titled Meeting, creating a note in Meetings, with the answer Spring show kickoff.",
				focus: [180, 80, 600],
			},
			{
				id: "done",
				title: "Start typing",
				text: "The date and tags are set, and your cursor is already under Notes.",
				alt: "A new note named 2026-11-11 Spring show kickoff in the Meetings folder, with date, attendees, and tags properties, and a first line typed under Notes.",
				focus: [215, 100, 640],
			},
		],
		runs: [
			{ kind: "you", label: "You answer", detail: "the meeting name" },
			{ kind: "template", label: "Template", detail: "files it in Meetings" },
			{ kind: "open", label: "Opens", detail: "with the cursor in place" },
		],
	},
	{
		id: "book",
		level: "Complex",
		tab: "Look up a book",
		title: "Look up a book and get a finished note",
		summary: "A macro that searches Open Library, then fills in your template.",
		package: "book-finder",
		href: "/docs/Examples/Macro_BookFinder/",
		steps: [
			{
				id: "ask",
				title: "Type part of the title",
				text: "The macro starts by asking what you are looking for.",
				alt: "QuickAdd's Find a book prompt with piranesi typed in.",
				focus: [180, 80, 600],
			},
			{
				id: "pick",
				title: "Pick the right book",
				text: "A short script searches Open Library. No account or API key.",
				alt: "A list of matching books with covers, authors, and years. Piranesi by Susanna Clarke, 2020, is highlighted.",
				focus: [130, 80, 700],
			},
			{
				id: "done",
				title: "Get the whole note",
				text: "Author, year, and page count land in properties you can sort. The cover comes too.",
				alt: "The finished Piranesi note in the Books folder, with authors, published, pages, and status properties and the book's cover.",
				focus: [215, 70, 600],
			},
			{
				id: "macro",
				title: "It took two steps to build",
				text: "One script and one template, in this order. Add your own around them.",
				alt: "The macro's settings page in Obsidian. Its commands are BookFinder and Book note.",
				focus: [270, 50, 640],
			},
		],
		runs: [
			{ kind: "you", label: "You search", detail: "and pick a book" },
			{ kind: "script", label: "Script", detail: "asks Open Library" },
			{ kind: "template", label: "Template", detail: "fills in Books/" },
			{ kind: "open", label: "Opens", detail: "the finished note" },
		],
	},
	{
		id: "day",
		level: "Very complex",
		tab: "Shut down the day",
		title: "Shut down the day across three notes",
		summary: "One form closes today, sets up tomorrow, and logs the numbers.",
		package: "daily-shutdown",
		href: "/docs/Examples/Macro_DailyShutdown/",
		steps: [
			{
				id: "before",
				title: "End of the day",
				text: "Three tasks done, two still open in today’s note.",
				alt: "A daily note for Wednesday, 11 November with three ticked tasks, two open tasks, and a short log.",
				focus: [215, 60, 560],
			},
			{
				id: "form",
				title: "Answer one form",
				text: "The macro has read the note and counted. You choose what moves on.",
				alt: "A form titled Shut down the day, 3 done, 2 still open. It asks for the best part of today, energy on a slider, and which open tasks move to tomorrow.",
				focus: [180, 70, 600],
			},
			{
				id: "today",
				title: "Today is closed",
				text: "A summary is added, and the moved tasks are marked.",
				alt: "The daily note with a new Shutdown section reading Finished 3, moved 2 to tomorrow, Energy 4 out of 5, and the best part of the day.",
				focus: [215, 180, 560],
			},
			{
				id: "tomorrow",
				title: "Tomorrow is ready",
				text: "The open tasks join what was already there. With nothing open, this step is skipped.",
				alt: "The next day's daily note with Dentist at 09:30 followed by the two tasks that moved.",
				focus: [215, 60, 560],
			},
			{
				id: "log",
				title: "The log has a new row",
				text: "Done, moved, and energy, one row per day.",
				alt: "A Shutdown log note with a table of days, tasks done, tasks moved, and energy. The last row is 2026-11-11.",
				focus: [215, 60, 560],
			},
		],
		runs: [
			{ kind: "script", label: "Script", detail: "reads today" },
			{ kind: "you", label: "You answer", detail: "one form" },
			{ kind: "capture", label: "Capture", detail: "closes today" },
			{ kind: "if", label: "If tasks move", detail: "run one more" },
			{ kind: "capture", label: "Capture", detail: "fills tomorrow", branch: true },
			{ kind: "capture", label: "Capture", detail: "logs the day" },
		],
	},
];
