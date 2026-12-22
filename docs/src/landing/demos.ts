/**
 * The four workflows the landing page plays.
 *
 * Frames are unretouched captures of QuickAdd running the package named here in
 * Obsidian: `public/img/home/<demo>-<step>-<theme>.webp` in a 960x560 window,
 * and `m-<demo>-<step>-<theme>.webp` in Obsidian's phone layout. The last step
 * of "day" sets crops of the same notes side by side.
 */
export type NodeKind = "you" | "capture" | "template" | "script" | "if" | "open";

export interface FlowNode {
	kind: NodeKind;
	label: string;
	detail: string;
}

export interface Demo {
	id: string;
	level: string;
	tab: string;
	/** Tab name on phones. */
	short: string;
	/** What you have at the end. */
	outcome: string;
	package: string;
	href: string;
	/** Height of the phone frames, which are 390 wide. */
	phoneHeight: number;
	/** What runs, in order. A pair is a condition and the step that only runs when it holds. */
	flow: (FlowNode | [FlowNode, FlowNode])[];
	/** `flow` lists the parts of the flow at work in this step. */
	steps: { id: string; title: string; text: string; alt: string; flow: number[] }[];
}

export const demos: Demo[] = [
	{
		id: "inbox",
		level: "Simple",
		tab: "Catch a thought",
		short: "Thought",
		outcome: "One line in your inbox, your place kept",
		package: "inbox-capture",
		href: "/docs/Examples/Capture_QuickInbox/",
		phoneHeight: 460,
		flow: [
			{ kind: "you", label: "You type", detail: "one line" },
			{ kind: "capture", label: "Capture", detail: "adds it to Inbox.md" },
		],
		steps: [
			{
				id: "type",
				title: "You press your hotkey and type",
				text: "The prompt opens over the note you are in.",
				alt: "Obsidian with a project note open and QuickAdd's Quick capture prompt over it. The target is Inbox.md and the entry reads Ask the framer about non-reflective glass.",
				flow: [0],
			},
			{
				id: "file",
				title: "QuickAdd files the line",
				text: "You are back in your note, cursor where it was.",
				alt: "The same project note, with a notice reading Captured to bottom of Inbox.",
				flow: [1],
			},
			{
				id: "read",
				title: "You read it when you have time",
				text: "Each thought is on its own line, with the date and time.",
				alt: "Inbox.md with four timestamped lines. The last one reads 2026-11-11 14:32 Ask the framer about non-reflective glass.",
				flow: [0, 1],
			},
		],
	},
	{
		id: "meeting",
		level: "Medium",
		tab: "Start a meeting note",
		short: "Meeting",
		outcome: "A dated note, filed and ready to type in",
		package: "meeting-notes",
		href: "/docs/Examples/Template_MeetingNotes/",
		phoneHeight: 460,
		flow: [
			{ kind: "you", label: "You answer", detail: "one question" },
			{ kind: "template", label: "Template", detail: "fills in the note" },
			{ kind: "open", label: "Open", detail: "cursor in place" },
		],
		steps: [
			{
				id: "name",
				title: "You press your hotkey and name it",
				text: "One answer becomes the file name and the heading.",
				alt: "QuickAdd's prompt titled Meeting, creating a note in Meetings, with the answer Spring show kickoff.",
				flow: [0],
			},
			{
				id: "create",
				title: "QuickAdd creates the note",
				text: "It is in Meetings, with today’s date and a tag.",
				alt: "A new note named 2026-11-11 Spring show kickoff in the Meetings folder, with date, attendees, and tags properties and an empty bullet under Notes.",
				flow: [1],
			},
			{
				id: "write",
				title: "You start typing",
				text: "The cursor was already under Notes.",
				alt: "The same note with a first line typed under Notes: Twelve pieces, one room. Maya picks the running order.",
				flow: [2],
			},
		],
	},
	{
		id: "book",
		level: "Multi-step",
		tab: "Look up a book",
		short: "Book",
		outcome: "A book note you never had to fill in",
		package: "book-finder",
		href: "/docs/Examples/Macro_BookFinder/",
		phoneHeight: 460,
		flow: [
			{ kind: "you", label: "You search", detail: "by title" },
			{ kind: "script", label: "Script", detail: "asks Open Library" },
			{ kind: "you", label: "You pick", detail: "the right book" },
			{ kind: "template", label: "Template", detail: "writes the note" },
		],
		steps: [
			{
				id: "ask",
				title: "You type part of the title",
				text: "An author or an ISBN works too.",
				alt: "QuickAdd's Find a book prompt with piranesi typed in.",
				flow: [0],
			},
			{
				id: "pick",
				title: "You pick the right book",
				text: "A short script has searched Open Library. No API key.",
				alt: "A list of matching books with covers, authors, and years. Piranesi by Susanna Clarke, 2020, is highlighted.",
				flow: [1, 2],
			},
			{
				id: "write",
				title: "QuickAdd writes the note",
				text: "Author, year, and pages are properties you can sort by.",
				alt: "The finished Piranesi note in the Books folder, with authors, published, pages, and status properties and the book's cover.",
				flow: [3],
			},
			{
				id: "edit",
				title: "You can change any part",
				text: "The macro is one script and one template, in a list.",
				alt: "The macro's settings page in Obsidian. Its commands are BookFinder and Book note.",
				flow: [0, 1, 2, 3],
			},
		],
	},
	{
		id: "day",
		level: "Full workflow",
		tab: "Shut down the day",
		short: "Shutdown",
		outcome: "Today closed, tomorrow set up, one row logged",
		package: "daily-shutdown",
		href: "/docs/Examples/Macro_DailyShutdown/",
		phoneHeight: 545,
		flow: [
			{ kind: "script", label: "Script", detail: "reads today’s note" },
			{ kind: "you", label: "You answer", detail: "one form" },
			[
				{ kind: "if", label: "If", detail: "tasks are moving" },
				{ kind: "capture", label: "Capture", detail: "sets up tomorrow" },
			],
			{ kind: "capture", label: "Capture", detail: "closes today" },
			{ kind: "capture", label: "Capture", detail: "logs the day" },
		],
		steps: [
			{
				id: "run",
				title: "You run it at day’s end",
				text: "QuickAdd reads today’s note: three done, two open.",
				alt: "A daily note for Wednesday, 11 November with three ticked tasks and two open ones.",
				flow: [0],
			},
			{
				id: "form",
				title: "You answer one form",
				text: "You choose which open tasks move on.",
				alt: "A form titled Shut down the day, 3 done, 2 still open. It asks for the best part of today, energy on a slider, and which open tasks move to tomorrow.",
				flow: [1],
			},
			{
				id: "tomorrow",
				title: "QuickAdd sets up tomorrow",
				text: "With nothing to move, it skips this step.",
				alt: "The next day's daily note with Dentist at 09:30 followed by the two tasks that moved.",
				flow: [2],
			},
			{
				id: "today",
				title: "QuickAdd closes today",
				text: "It adds a summary below the day’s tasks.",
				alt: "The daily note with a new Shutdown section reading Finished 3, moved 2 to tomorrow, Energy 4 out of 5, and the best part of the day.",
				flow: [3],
			},
			{
				id: "log",
				title: "QuickAdd logs the day",
				text: "Done, moved, and energy, one row per day.",
				alt: "A Shutdown log note with a table of days, tasks done, tasks moved, and energy. The last row is 2026-11-11.",
				flow: [4],
			},
			{
				id: "payoff",
				title: "You get three updated notes",
				text: "All from one keypress and one form.",
				alt: "Before and after, side by side. Today gained a Shutdown summary and two tasks marked as moved. Tomorrow gained those two tasks. The shutdown log gained a row.",
				flow: [0, 1, 2, 3, 4],
			},
		],
	},
];
