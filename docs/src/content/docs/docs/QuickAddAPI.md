---
title: QuickAdd API
description: "Full reference for the QuickAdd API: input prompts, suggesters, file operations, AI prompts and agents, and choice execution"
slug: docs/QuickAddAPI
---

The QuickAdd API is a set of JavaScript methods you can call from
[macros](/docs/Choices/MacroChoice/), [user scripts](/docs/UserScripts/), and
[inline scripts](/docs/InlineScripts/). Reach for it when a workflow needs logic
a choice can't express on its own: ask the user a question, run another choice,
call an AI model, or read values already in your vault.

| Module | What it does |
| --- | --- |
| [User input](#user-input-methods) | Ask for text, pick from a list, confirm, or collect several answers at once |
| [Choice execution](#choice-execution) | Pick, look up, or run a choice, or apply a template to the current note |
| [Packages](#packages) | Install a ready-made package that your plugin ships |
| [Formatting](#formatting) | Run format syntax such as `{{DATE}}` or `{{VALUE:name}}` on a string |
| [Utility](#utility-module) | Read and set the clipboard, read the editor's selection |
| [Date](#date-module) | Format today, tomorrow, yesterday, or any day offset |
| [AI](#ai-module) | Send prompts, build tool-calling agents, get structured output |
| [Field suggestions](#field-suggestions-module) | List the values a property already has across your vault |

:::tip[Start with the overview]

If you are choosing which API surface to use, read the
[API overview](/docs/Advanced/APIOverview/) first.

:::

## Get the API {#accessing-the-api}

### In a user script or macro
```javascript
module.exports = async (params) => {
    const { quickAddApi, app, variables } = params;
    // Use quickAddApi here
};
```

### From another plugin or the developer console
```javascript
const quickAddApi = app.plugins.plugins.quickadd.api;
// Use the API methods
```

### From a Templater script
```javascript
<%*
const quickAddApi = app.plugins.plugins.quickadd.api;
const result = await quickAddApi.inputPrompt("Enter value:");
tR += result;
%>
```

## User input methods

### `requestInputs(inputs: RequestInputSpec[], options?: { title?: string; description?: string }): Promise<Record<string, any>>` {#requestinputs}
Opens a one-page modal to collect multiple inputs in one go. Values already present in `variables` are used and not re-asked. Returned values are also stored into `variables`.

**Behavior:**
- Uses existing values for any ids that already exist in `variables` (including empty strings).
- Prompts only for missing (`undefined`/`null`) inputs.
- If the user closes the modal without submitting, the promise rejects with `MacroAbortError("Input cancelled by user")`.

**Options:**
- `title`: The form heading. Defaults to "Provide inputs" when omitted or blank.
- `description`: Guidance shown below the heading. Line breaks are kept. A blank description shows nothing.

**Input fields:**
- `id` (string, required): the variable that holds the answer.
- `label` (string): the field's name in the form. Defaults to `id`.
- `type`: `"text"`, `"number"`, `"textarea"`, `"dropdown"`, `"date"`, `"field-suggest"`, `"suggester"`, or `"slider"`.
- `placeholder` and `description` (string).
- `defaultValue`: the starting answer. For a `dropdown` or `suggester`, it can be one of `options`. For a multi-select `suggester`, it can be an array of picks.
- `options` (array): the choices of a `dropdown` or `suggester`. Options can be strings or other values, such as `TFile` objects.
- `displayOptions` (`string[]` or `(value, index, options) => string`): the text shown for each option, like the `displayItems` of `suggester()`. An option without a display text shows the option itself.
- `numericConfig` (`{ min?: number; max?: number; step?: number }`), `sliderConfig` (`{ min: number; max: number; step?: number }`), and `dateFormat` (string).
- `optional` (boolean): the field may be left empty.
- `suggest`, `builtinSuggestions` and `preview` (for `text` and `textarea`): completions as the user types and a live preview under the field, as in `inputPrompt`. See [Suggestions and a live preview](#input-prompt-suggestions).
- `suggesterConfig` (object, for `suggester`):
  - `allowCustomInput` (boolean): accept text that is not one of `options`. Defaults to `true`.
  - `caseSensitive` (boolean): match options in the same case only.
  - `multiSelect` (boolean): pick several options.
  - `returnArray` (boolean): return a multi-select's picks as an array.
  - `separator` (string): the text between a multi-select's picks when they are returned as one string. Defaults to `", "`.
  - `renderItem` (`(value, el) => void`): draws an option's row in the list. `value` is the option itself.

**Field types:**
- `text`: Single-line text input
- `number`: Numeric input, optionally bounded by `numericConfig`
- `textarea`: Multi-line text input
- `dropdown`: Fixed dropdown menu (no search, must select from list)
- `date`: Date input with natural language support (short aliases like `t`, `tm`, `yd` are supported and configurable in settings)
- `field-suggest`: Vault field suggestions (uses `{{FIELD:...}}` syntax)
- `slider`: Bounded numeric input with a slider and editable number field. Requires `sliderConfig.min` and `sliderConfig.max`; `sliderConfig.step` defaults to `1`. Invalid slider configs fall back to `number`.
- `suggester`: Searchable autocomplete over `options`
  - With `multiSelect: true`, each pick shows as a chip above the search box. See [Multi-select suggester](#multi-select-suggester).

**Return values:**
- A `dropdown` or `suggester` returns the picked option itself, so an object option comes back as the same object. Text the user typed comes back as a string.
- A multi-select `suggester` returns its picks as one string joined with `separator`. With `returnArray: true`, it returns an array of picks instead. It also returns an array when `options` holds values that are not strings and no `separator` is set.
- Every other field returns a string.

**Example:**
```javascript
const values = await quickAddApi.requestInputs([
  { id: "project", label: "Project", type: "text", defaultValue: "Inbox" },
  { id: "due", label: "Due", type: "date", dateFormat: "YYYY-MM-DD" },
  { id: "confidence", label: "Confidence", type: "slider", defaultValue: "50", sliderConfig: { min: 0, max: 100, step: 5 } },
  { id: "status", label: "Status", type: "dropdown", options: ["Todo","Doing","Done"] },
  { 
    id: "tags", 
    label: "Tags", 
    type: "suggester", 
    options: ["work", "personal", "urgent", "review"],
    placeholder: "Type to search tags...",
    suggesterConfig: { caseSensitive: false }
  }
]);
```

**Form title and description:**
```javascript
const values = await quickAddApi.requestInputs(
  [
    { id: "wins", label: "Wins", type: "textarea" },
    { id: "energy", label: "Energy", type: "slider", sliderConfig: { min: 1, max: 5 } },
  ],
  {
    title: "Weekly review",
    description: "Answer what applies. Leave the rest blank.",
  }
);
```

**Options from Dataview:**
```javascript
// Get dynamic options from Dataview
const dv = app.plugins.plugins.dataview?.api;
const projectNames = dv?.pages()
  .where(p => p.type === "project")
  .map(p => p.file.name)
  .array() ?? ["Inbox"];

const values = await quickAddApi.requestInputs([
  {
    id: "project",
    label: "Select Project",
    type: "suggester",
    options: projectNames,
    placeholder: "Start typing project name..."
  }
]);
```

#### Multi-select suggester

Each pick shows as a chip above the search box, so an option or typed entry with a comma in it stays one pick.

- Enter adds the highlighted row. When nothing matches the typed text, that row is **Add “text”**, which adds the text as a custom pick.
- Backspace in an empty search box removes the last chip. A chip's **×** button removes that chip.
- Text left in the search box when you submit is added as a pick.
- With `allowCustomInput: false`, only `options` can be picked.

Set `returnArray: true` to get the picks as an array:

```javascript
const values = await quickAddApi.requestInputs([
  {
    id: "topics",
    label: "Topics",
    type: "suggester",
    options: ["A string, with stuff after a comma", "Another string"],
    suggesterConfig: { multiSelect: true, returnArray: true },
  },
]);

// values.topics = ["A string, with stuff after a comma", "Another string"]
```

The variable holds the same array. A template step after this script that writes `topics: {{VALUE:topics}}` in its frontmatter gets a YAML list:

```yaml
topics:
  - A string, with stuff after a comma
  - Another string
```

Without `returnArray`, the picks come back as one string, joined with `", "` or with `separator`:

```javascript
const values = await quickAddApi.requestInputs([
  {
    id: "topics",
    label: "Topics",
    type: "suggester",
    options: ["A string, with stuff after a comma", "Another string"],
    suggesterConfig: { multiSelect: true, separator: "; " },
  },
]);

// values.topics = "A string, with stuff after a comma; Another string"
```

**Options that are not strings:**

```javascript
const people = app.vault.getMarkdownFiles()
  .filter((file) => file.path.startsWith("People/"));

const { lead, attendees } = await quickAddApi.requestInputs([
  {
    id: "lead",
    label: "Lead",
    type: "suggester",
    options: people,
    displayOptions: (file) => file.basename,
  },
  {
    id: "attendees",
    label: "Attendees",
    type: "suggester",
    options: people,
    displayOptions: (file) => file.basename,
    suggesterConfig: { multiSelect: true },
  },
]);

// lead is the picked TFile, or the typed text.
// attendees is an array of the picked TFiles and any typed names.
```

In a note body, a `{{VALUE}}` token writes an object answer with `String()`. In YAML frontmatter, objects with circular references such as `TFile` fail property serialization and write empty values. When a template uses the answer, pass strings as `options` and use `displayOptions` for the labels.

### `inputPrompt(header: string, placeholder?: string, value?: string, options?: { cursorAtEnd?: boolean, suggest?: Function, builtinSuggestions?: boolean, preview?: Function, imagePaste?: { sourcePath?: string } }): Promise<string>`
Opens a prompt that asks for text input.

**Parameters:**
- `header`: The prompt title/question
- `placeholder`: (Optional) Placeholder text in the input field
- `value`: (Optional) Default value
- `options.cursorAtEnd`: (Optional) When `true`, places the caret after the default value instead of selecting it
- `options.suggest`: (Optional) Offers completions as the user types. See [Suggestions and a live preview](#input-prompt-suggestions).
- `options.builtinSuggestions`: (Optional) Set to `false` to turn off QuickAdd's own `[[` and `#` suggestions in this prompt. Defaults to `true`.
- `options.preview`: (Optional) Shows what the text will do, below the field. See [Suggestions and a live preview](#input-prompt-suggestions).
- `options.imagePaste`: (Optional) Accept pasted or dropped images. QuickAdd saves each image as a vault attachment and inserts an embed link at the caret, except a vault image included in a file drop, which is embedded in place without copying. Clipboard text wins on paste. Image files win on drop because file managers also provide the filesystem path as text. Dropped images keep a sanitized original file name. Only enable this when the value flows into note content. File name and path prompts never accept images because an embed link would corrupt the path. `sourcePath` is the note path the link will live in when known. Omit it to get vault-root links that resolve from anywhere.

**Returns:** Promise resolving to the entered string.

**Cancellation:** If the user cancels or presses Escape, the promise rejects with `MacroAbortError("Input cancelled by user")`. Letting it bubble will stop the macro automatically. Catch it only if your script wants to handle the cancellation itself.

**Example:**
```javascript
try {
	const name = await quickAddApi.inputPrompt(
		"What's your name?",
		"Enter your full name",
		"John Doe"
	);
	console.log(`Hello, ${name}!`);
} catch (error) {
	if (error?.name === "MacroAbortError") {
		// Optional: perform cleanup before QuickAdd aborts the macro
		return;
	}
	throw error;
}
```

#### Suggestions and a live preview {#input-prompt-suggestions}

`suggest` and `preview` are functions you pass to `inputPrompt` or `wideInputPrompt`, or set on a `text` or `textarea` field of [`requestInputs`](#requestinputs). QuickAdd calls `suggest` as the user types, and `preview` when the prompt or form opens and whenever the text changes. Both can be async: only the answer for the latest text is shown.

Return strings from `suggest` to complete the whole field:

```javascript
const books = ["Dune", "Dracula", "Emma"];
const book = await quickAddApi.inputPrompt("Book", "", "", {
	suggest: ({ value }) =>
		books.filter((title) => title.toLowerCase().includes(value.toLowerCase())),
});
```

To complete only the word being typed, find it with `matchBefore` and pass the match as `replace`. This script reads one-line tasks such as `pay rent ^tomorrow #bills +Finances`:

```javascript
module.exports = async ({ quickAddApi, variables, obsidian: { moment } }) => {
	const day = (label, date) => ({ label, detail: date.format("ddd M/D") });
	const sources = {
		"^": [
			day("today", moment()),
			day("tomorrow", moment().add(1, "day")),
			day("end of month", moment().endOf("month")),
		],
		"#": [{ label: "bills" }, { label: "errands" }],
		"+": [{ label: "Finances" }, { label: "Home" }],
	};

	const suggest = ({ matchBefore }) => {
		// \B: the symbol starts a word, so "a+b" is not a project.
		const token = matchBefore(/\B([\^#+])([^\^#+]*)/);
		if (!token) return;
		const [, symbol, query] = token;
		return sources[symbol]
			.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase()))
			.map((item) => ({ ...item, insertText: `${symbol}${item.label} `, replace: token }));
	};

	const preview = ({ value }) => {
		const [title, ...tokens] = value.split(/\B(?=[\^#+])/);
		if (!title.trim()) return;
		return createFragment((el) => {
			el.createEl("strong", { text: title.trim() });
			el.createDiv({ text: tokens.map((token) => token.trim()).join(" · ") });
		});
	};

	variables.task = await quickAddApi.inputPrompt("Add task", "", "", { suggest, preview });
};
```

In a form, each field takes its own functions:

```javascript
const people = ["Ann", "Bob"];

const { line, start } = await quickAddApi.requestInputs([
	{
		id: "line",
		label: "Meeting",
		type: "text",
		suggest: ({ matchBefore }) => {
			const person = matchBefore(/\B@(\w*)/);
			return person && people
				.filter((name) => name.toLowerCase().startsWith(person[1].toLowerCase()))
				.map((name) => ({ label: name, insertText: `@${name} `, replace: person }));
		},
		preview: ({ value }) => value && `Creates: ${value}`,
		builtinSuggestions: false,
	},
	{ id: "start", label: "Start", type: "text" },
]);
```

Both functions receive the text of their own field, not of the form's other fields:

| Property | Value |
| --- | --- |
| `value` | The text in the field |
| `selectionStart`, `selectionEnd` | The cursor. They differ only while text is selected |
| `matchBefore(pattern)` | The match of a regular expression that ends at the cursor, or `null`. It is a normal match array that also has `start` and `end`, its place in `value` |

`suggest` returns an array of strings or of objects with these fields:

| Field | Value |
| --- | --- |
| `label` | The text in the list |
| `detail` | (Optional) Muted text at the end of the row |
| `insertText` | (Optional) The text that picking the row types. Defaults to `label` |
| `replace` | (Optional) `{ start, end }`, the part of `value` it replaces. Defaults to the whole field. With `null`, as from a `matchBefore` that found nothing, the suggestion is not offered |
| `cursorOffset` | (Optional) Where the cursor lands inside `insertText`. Defaults to its end |
| `render` | (Optional) `(el) => void`: draws the row itself, for example with an icon. `label` shows if it fails |

`preview` returns a string or a DOM node. Return nothing or an empty string to hide the preview.

**Keyboard:** While the list is open, **↑** and **↓** move through it, **Enter** and **Tab** pick the highlighted row, and **Escape** closes the list but not the prompt. **Ctrl/Cmd+Enter** submits, also while the list is open. The keys work as usual again once it is closed.

**QuickAdd's own suggestions:** [Notes after `[[` and tags after `#`](/docs/SuggesterSystem/) show whenever `suggest` has nothing to offer: it returns nothing, `false` or an empty array. If those characters mean something else in your text, set `builtinSuggestions: false`. Then only `suggest` fills the list, and without a `suggest` the field has no list.

If one of the functions throws or rejects, or a suggestion has no label or a `replace` outside the text, QuickAdd shows the error once and the prompt keeps working. When a run's prompts are answered outside Obsidian, as with the [CLI](/docs/Advanced/CLI/), neither function is called.

### `wideInputPrompt(header: string, placeholder?: string, value?: string, options?: { cursorAtEnd?: boolean, suggest?: Function, builtinSuggestions?: boolean, preview?: Function, imagePaste?: { sourcePath?: string } }): Promise<string>`
Opens a wider prompt for longer text input (multi-line).

**Parameters:** Same as `inputPrompt`, including every option.

**Returns:** Promise resolving to the entered string. Cancelling rejects with `MacroAbortError` (same as `inputPrompt`).

**Keyboard:** Pressing **Tab** inserts a tab character at the cursor (handy for nested Markdown lists) instead of moving focus; with text selected, Tab indents every line the selection touches. **Shift+Tab** still moves focus out of the field. See [multi-line input](/docs/FormatSyntax/#value-multiline).

**Example:**
```javascript
const description = await quickAddApi.wideInputPrompt(
    "Project Description",
    "Enter a detailed description...",
    "This project aims to..."
);
```

### `yesNoPrompt(header: string, text?: string): Promise<boolean>`
Opens a confirmation dialog with Yes/No buttons.

**Parameters:**
- `header`: The dialog title
- `text`: (Optional) Additional explanation text

**Returns:** Promise resolving to `true` (Yes) or `false` (No). If the user closes the dialog without answering, the promise rejects with `MacroAbortError`.

**Example:**
```javascript
const confirmed = await quickAddApi.yesNoPrompt(
    "Delete Note?",
    "This action cannot be undone."
);

if (confirmed) {
    // Proceed with deletion
}
```

### `infoDialog(header: string, text: string[] | string): Promise<void>`
Shows an information dialog with an OK button.

**Parameters:**
- `header`: Dialog title
- `text`: Single string or array of strings (for multiple lines)

**Example:**
```javascript
await quickAddApi.infoDialog(
    "Operation Complete",
    [
        "Files processed: 10",
        "Errors: 0",
        "Time taken: 2.5 seconds"
    ]
);
```

### `suggester(displayItems: string[] | Function, actualItems: any[], placeholder?: string, allowCustomInput?: boolean, options?: { renderItem?: (value: any, el: HTMLElement) => void }): Promise<any>`
Opens a single-selection prompt with searchable options. Can optionally allow custom input not in the predefined list.

`quickAddApi.suggester(...)` is single-select only. It returns one selected `actualItems` value, or a custom string when `allowCustomInput` is enabled. For multiple selections, use `checkboxPrompt(...)` for a list of string options, or [`requestInputs(...)`](#multi-select-suggester) with a `type: "suggester"` input and `suggesterConfig.multiSelect: true`. `requestInputs` also takes `displayOptions` and options that are not strings, and returns the picked values themselves.

**Parameters:**
- `displayItems`: Array of display strings OR a map function
- `actualItems`: Array of actual values to return (strings or objects)
- `placeholder`: (Optional) Placeholder text shown in the suggester
- `allowCustomInput`: (Optional) When `true`, allows users to enter custom text not in `actualItems`. Defaults to `false`
- `options.renderItem`: (Optional) Custom renderer `(value, el) => void` to control how each suggestion row is drawn

**Returns:** Promise resolving to the selected value or custom input. Cancelling rejects with `MacroAbortError`.

**Examples:**

Basic usage:
```javascript
const fruit = await quickAddApi.suggester(
    ["🍎 Apple", "🍌 Banana", "🍊 Orange"],
    ["apple", "banana", "orange"]
);
```

With placeholder text:
```javascript
const fruit = await quickAddApi.suggester(
    ["🍎 Apple", "🍌 Banana", "🍊 Orange"],
    ["apple", "banana", "orange"],
    "Choose your favorite fruit"
);
```

With map function:
```javascript
const files = app.vault.getMarkdownFiles();
const selectedFile = await quickAddApi.suggester(
    file => file.basename,  // Display just the filename
    files                   // Return the full file object
);
```

Complex objects:
```javascript
const tasks = [
    { id: 1, title: "Task 1", priority: "high" },
    { id: 2, title: "Task 2", priority: "low" }
];

const selectedTask = await quickAddApi.suggester(
    task => `${task.title} (${task.priority})`,
    tasks,
    "Select a task to edit"
);
```

Allow custom input (like quick switcher):
```javascript
// User can select from existing tags or type a new one
const existingTags = ["#project", "#personal", "#work"];
const selectedTag = await quickAddApi.suggester(
    existingTags,
    existingTags,
    "Select existing tag or type new one",
    true  // allowCustomInput = true
);
// Returns either an existing tag or the user's custom input
```

#### Custom rendering
You can take full control over how suggestions are rendered by providing `options.renderItem`. The function receives the actual item value and the suggestion row element. If the renderer throws, QuickAdd falls back to default rendering.

Custom-rendered list (no custom input):
```javascript
// Shows a color dot + subtitle; stores result in variables.project
module.exports = async (params) => {
  const { quickAddApi } = params;

  const items = [
    { name: 'Inbox',   path: 'Projects/Inbox.md',   status: 'Active' },
    { name: 'Roadmap', path: 'Projects/Roadmap.md', status: 'Paused' },
    { name: 'Backlog', path: 'Projects/Backlog.md', status: 'Done' },
  ];

  const values = items.map(i => i.name);
  const meta = Object.fromEntries(items.map(i => [i.name, i]));

  const selected = await quickAddApi.suggester(
    values,         // display items
    values,         // actual items
    'Pick a project',
    false,          // allowCustomInput
    {
      renderItem: (value, el) => {
        const info = meta[value] || {};
        const row = el.createEl('div');
        const title = row.createEl('div', { cls: 'qa-title' });

        const dot = title.createEl('span');
        dot.setAttr('style', 'display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;'
          + `background:${statusColor(info.status)};`);

        title.createEl('span', { text: value });

        const sub = row.createEl('div', { text: info.path || '' });
        sub.setAttr('style', 'font-size:12px;color:var(--text-muted);');
      }
    }
  );

  if (!selected) return;
  params.variables.project = selected;
  return selected;

  function statusColor(status) {
    switch (status) {
      case 'Active': return 'var(--text-accent)';
      case 'Paused': return 'orange';
      case 'Done':   return 'var(--interactive-accent)';
      default:       return 'var(--text-muted)';
    }
  }
};
```

Allow custom input with tailored rendering:
```javascript
// Highlights when value is new; stores result in variables.project
module.exports = async (params) => {
  const { quickAddApi } = params;
  const values = ['Inbox', 'Roadmap', 'Backlog'];

  const selected = await quickAddApi.suggester(
    values,
    values,
    'Type a new project or pick…',
    true, // allowCustomInput
    {
      renderItem: (value, el) => {
        const isNew = !values.includes(value);
        const row = el.createEl('div');

        const title = row.createEl('div', { text: value });
        title.setAttr('style', 'font-weight:600;');

        const hint = isNew ? 'New project (press Enter to create)' : 'Existing project';
        const sub = row.createEl('div', { text: hint });
        sub.setAttr('style', 'font-size:12px;color:var(--text-muted);');
      }
    }
  );

  if (!selected) return;
  params.variables.project = selected;
  return selected;
};
```

### `checkboxPrompt(items: string[], selectedItems?: string[], header?: string): Promise<string[]>`
Opens a checkbox prompt allowing multiple selections.

![Searchable checkbox prompt with selected options and fixed action buttons](/img/checkbox-prompt-searchable.png)

**Parameters:**
- `items`: Array of options to display
- `selectedItems`: (Optional) Array of pre-selected items
- `header`: (Optional) Title shown above the list

**Returns:** Promise resolving to an array of selected item strings.

**Example:**
```javascript
const features = await quickAddApi.checkboxPrompt(
    ["Dark Mode", "Auto-save", "Spell Check", "Line Numbers"],
    ["Auto-save", "Line Numbers"]  // Pre-selected
);

console.log("Enabled features:", features);
```

### `datePrompt(header: string, options?: { placeholder?: string, defaultValue?: string, dateFormat?: string }): Promise<string>`
Opens the date prompt: a text field that understands dates like `tomorrow` or `next friday`, with a calendar and a preview below it.

**Parameters:**
- `header`: The prompt title
- `options.placeholder`: (Optional) Placeholder text in the field
- `options.defaultValue`: (Optional) Date the field starts with, such as `2026-01-05` or `today`
- `options.dateFormat`: (Optional) Moment.js format for the returned date

**Returns:** Promise resolving to the chosen date in `dateFormat`, or as an ISO timestamp (`2026-09-30T20:21:24.495Z`) when you leave `dateFormat` out. Text that isn't a date comes back as typed, and QuickAdd shows a notice that it couldn't parse it, so check the value if your script needs a real date. Submitting an empty field resolves to the `defaultValue` date, returned the same way, when you set one, and to `""` otherwise. Cancelling rejects with `MacroAbortError`.

**Example:**
```javascript
const due = await quickAddApi.datePrompt("Due date", { dateFormat: "YYYY-MM-DD" });
```

## Choice execution

### `executeChoice(choice: string | { id: string }, variables?: {[key: string]: any}, options?: { date?: string | Date }): Promise<void>`
Executes another QuickAdd choice programmatically. This is a one-way trigger: it passes variables into the target choice, waits for that choice to finish, and resolves with `undefined`. It does not return data from the target choice to the caller. After the target choice finishes, QuickAdd clears the temporary variable map used by that API execution. If you call it from inside a Macro script, do not expect the caller's current `params.variables` values to still be available afterward unless you saved or restored them yourself.

For the Macro data-flow implications, see [`executeChoice` is a trigger](/docs/VariablesDataFlow/#executechoice-is-a-trigger).

**Cancellation:** If the target choice is cancelled or aborted, for example because you pressed Escape at one of its prompts, the promise rejects with `MacroAbortError`, and an uncaught rejection stops your script. If no choice has that name or id, QuickAdd reports an error and the promise resolves.

**Parameters:**
- `choice`: The choice's name, or `{ id }` with the choice's id. A name runs the first choice with that name, in the order the settings list shows them. An id still works after the user renames the choice, so store the id if your code runs the same choice later. `pickChoice` and `getChoice` return it.
- `variables`: (Optional) Variables to pass to the choice
- `options.date`: (Optional) The day `{{DATE}}` should use. Pass a `Date`,
  `last week`, or `"ask"` if you want the picker.

**Example:**
```javascript
// Execute a template choice with variables
await quickAddApi.executeChoice("Create Meeting Note", {
    meetingTitle: "Project Review",
    attendees: "John, Jane, Bob",
    date: "2024-01-15",
    value: "Main agenda content"  // Special: maps to {{VALUE}}
});

await quickAddApi.executeChoice("Weekly review", {}, { date: "lw" });

// Run a choice by the id you stored
await quickAddApi.executeChoice({ id: choiceId }, { value: "Main agenda content" });
```

Batch processing example:
```javascript
const contacts = [
    { name: "John Doe", email: "john@example.com", company: "ACME" },
    { name: "Jane Smith", email: "jane@example.com", company: "Tech Corp" }
];

for (const contact of contacts) {
    await quickAddApi.executeChoice("Create Contact", {
        contactName: contact.name,
        contactEmail: contact.email,
        contactCompany: contact.company
    });
}
```

### `getChoice(choice: string | { id: string }): { id: string; name: string; type: "Template" | "Capture" | "Macro" | "Multi"; path: string[] } | null`
Looks up a choice without running it. Pass the choice's name or `{ id }`. A name returns the first choice with that name, in the order the settings list shows them. `path` lists the folder names from the top level down, with the choice's own name last. If no choice matches, `getChoice` returns `null` and shows no notice.

**Example:**
```javascript
const choice = quickAddApi.getChoice({ id: choiceId });
if (choice === null) {
    // The user deleted the choice.
}
```

### `pickChoice(options?: { placeholder?: string }): Promise<{ id: string; name: string; type: "Template" | "Capture" | "Macro"; path: string[] }>`
Opens the picker that **QuickAdd: Run** opens and resolves with the choice the user picks. The picked choice does not run. Folders open as they do in **QuickAdd: Run**, and only a Template, Capture, or Macro can be picked. Typing searches the choices inside folders too and shows each one's folder, whatever **Search nested choices** is set to. The result has the same shape as `getChoice` returns.

**Cancellation:** If the user closes the picker, the promise rejects with a cancellation. If there are no choices to pick, QuickAdd shows the same notice as **QuickAdd: Run**, opens nothing, and the promise rejects with a cancellation.

**Parameters:**
- `options.placeholder`: (Optional) The hint in the empty search field. The default is "Select a choice".

**Example:**
```javascript
try {
    const choice = await quickAddApi.pickChoice({ placeholder: "Choose a capture choice" });
    settings.choiceId = choice.id;
} catch {
    // The user closed the picker.
}
```

### `applyTemplateToActiveFile(templatePath: string, options?: { mode?: "cursor" | "top" | "bottom" | "replace" }): Promise<TFile | null>`
Applies a template to the active note without creating a new file. The template runs through the full QuickAdd format pipeline (`{{TITLE}}` and the unnamed `{{VALUE}}`/`{{NAME}}` resolve to the note's basename), and Templater syntax is processed. See [Apply template to note](/docs/ApplyTemplateToNote/) for the full behavior, including frontmatter merging.

**Parameters:**
- `templatePath`: Vault path to the template file
- `options.mode`: (Optional) How to apply the template. Defaults to `"replace"` for empty notes and `"bottom"` otherwise.
  - `"cursor"`: Insert at the cursor position (requires the note to be open in the active editor)
  - `"top"`: Insert below the note's frontmatter
  - `"bottom"`: Append to the end of the note
  - `"replace"`: Replace the entire note content

**Returns:** The target file, or `null` if nothing was applied (e.g., no active markdown note).

**Example:**
```javascript
// Apply a meeting template to the currently open note
await quickAddApi.applyTemplateToActiveFile("templates/meeting.md", {
    mode: "top"
});
```

## Packages

### `importPackage(packageJson: string): Promise<{ addedChoiceIds: string[]; skippedChoiceIds: string[]; writtenAssets: string[]; skippedAssets: string[] }>`
Imports a [package](/docs/Choices/Packages/) without the **Import package** review, so your plugin can install a ready-made workflow it ships. `packageJson` is the text of a `.quickadd.json` package. QuickAdd adds only what the vault doesn't have yet. It skips a choice whose id is already in the vault and a file that already exists, and never overwrites them, so a second import of the same package changes nothing. QuickAdd registers the commands of the imported choices right away, and the promise resolves after QuickAdd saves its settings.

If `packageJson` isn't a valid package, or the package can run code or runs a choice when Obsidian starts, the promise rejects and nothing changes. This API can't import such a package. The user can review and import it with **Import package…** in QuickAdd's settings, or review it with `quickadd:package-preview path=<file>` and import it with `quickadd:package-import path=<file> acknowledge=true`, where `<file>` is the package's path in the vault.

**Example:**
```javascript
const { addedChoiceIds, skippedChoiceIds } = await quickAddApi.importPackage(packageJson);
const choice = quickAddApi.getChoice({ id: "my-plugin-capture" });
```

## Formatting

### `format(input: string, variables?: {[key: string]: any}, shouldClearVariables?: boolean): Promise<string>`
Runs QuickAdd [format syntax](/docs/FormatSyntax/) on a string and resolves to the result. Tokens that need an answer, such as `{{VALUE:title}}` without a value, prompt for it.

**Parameters:**
- `input`: Text with format syntax
- `variables`: (Optional) Values for named tokens, such as `{ title: "My Document" }` for `{{VALUE:title}}`
- `shouldClearVariables`: (Optional, default `true`) When `true`, `params.variables` is left as `format` found it: the values you pass and the answers to its prompts are gone once it returns or rejects. Pass `false` to keep them for later steps.

**Returns:** Promise resolving to the formatted text. Cancelling one of its prompts rejects with `MacroAbortError`.

**Example:**
```javascript
const line = await quickAddApi.format(
    "Today is {{DATE}} and the title is {{VALUE:title}}",
    { title: "My Document" }
);
```

## Utility module

Access via `quickAddApi.utility`:

### `getClipboard(): Promise<string>`
Gets the current clipboard contents.

**Example:**
```javascript
const clipboardText = await quickAddApi.utility.getClipboard();
console.log("Clipboard contains:", clipboardText);
```

### `setClipboard(text: string): Promise<void>`
Sets the clipboard contents.

**Example:**
```javascript
await quickAddApi.utility.setClipboard("Hello, World!");
```

### `getSelection(): string`
Gets the currently selected text in the active editor. Returns an empty string if
there is no active editor or no selection.

### `getSelectedText(): string`
Like `getSelection()`, but shows an error notice when no Markdown editor is
active or nothing is selected. It still returns an empty string in those cases.
Use it when a missing selection is a mistake the user should hear about.

**Example:**
```javascript
const selection = quickAddApi.utility.getSelection();
if (selection) {
    console.log("Selected:", selection);
}
```

Combined example:
```javascript
// Transform clipboard contents
const original = await quickAddApi.utility.getClipboard();
const transformed = original.toUpperCase();
await quickAddApi.utility.setClipboard(transformed);
```

## Date module

Access via `quickAddApi.date`:

### `now(format?: string, offset?: number): string`
Gets formatted current date/time.

**Parameters:**
- `format`: (Optional) Moment.js format string, defaults to "YYYY-MM-DD"
- `offset`: (Optional) Day offset (negative for past, positive for future)

**Examples:**
```javascript
// Current date
const today = quickAddApi.date.now();  // "2024-01-15"

// Custom format
const timestamp = quickAddApi.date.now("YYYY-MM-DD HH:mm:ss");

// With offset
const nextWeek = quickAddApi.date.now("YYYY-MM-DD", 7);
const lastMonth = quickAddApi.date.now("YYYY-MM-DD", -30);
```

### `tomorrow(format?: string): string`
Shorthand for `now(format, 1)`.

### `yesterday(format?: string): string`
Shorthand for `now(format, -1)`.

**Example:**
```javascript
const yesterdayLog = `Daily Notes/${quickAddApi.date.yesterday()}.md`;
const tomorrowTask = `Tasks for ${quickAddApi.date.tomorrow("dddd, MMMM D")}`;
```

## AI module

Access via `quickAddApi.ai`:

### `prompt(prompt: string, model: string | {name: string, provider?: string}, settings?: object): Promise<object>`
Sends a prompt to an AI model and returns the response.

**Parameters:**
- `prompt`: The prompt text
- `model`: Model identifier. The model must be configured under one of the providers in **Settings → QuickAdd → AI Assistant**. Accepts:
  - A model name string, e.g. `"gpt-6-luna"`. Resolves to the first provider that serves it.
  - A provider-qualified string, e.g. `"openai/gpt-6-luna"`, where the prefix is a provider's stable ID (shown in the provider's edit form) or display name. Use this when two providers serve the same model name. If a provider literally serves a model whose id IS the whole string (for example, `openai/gpt-6-luna` on a proxy), that literal model wins. Use the object form to override.
  - An object, e.g. `{name: "gpt-6-luna", provider: "openai"}`. With `provider` set, the lookup is scoped to exactly that provider and cannot be shadowed by literal slash-named models.
- `settings`: (Optional) Configuration object:
  - `variableName`: Output variable name (default: "output")
  - `shouldAssignVariables`: Auto-assign to variables (default: false)
  - `assignToVariable`: Names the output variable and assigns it in one step, so `{ assignToVariable: "summary" }` writes `{{VALUE:summary}}` for later steps. It wins over `variableName`.
  - `modelOptions`: Provider-specific parameters. For GPT-6 Luna, use `max_completion_tokens` to limit output.
  - `showAssistantMessages`: Show AI responses in UI (default: true)
  - `systemPrompt`: Override system prompt (default: the **Default system prompt** in the AI Assistant settings)

AI calls fail while **Disable AI & online features** is on, which it is by
default. See [Settings](/docs/Settings/#ai--online).

**Returns:** Object with:
- `[variableName]`: The AI response
- `[variableName]-quoted`: The response in markdown quote format

**Example using string:**
```javascript
const result = await quickAddApi.ai.prompt(
    "Summarize this text: " + noteContent,
    "gpt-6-luna",
    {
        variableName: "summary"
    }
);

console.log(result.summary);
// Use in template: {{VALUE:summary}}
```

**Example using Model object:**
```javascript
const result = await quickAddApi.ai.prompt(
    "What is the capital of France?",
    {name: "gpt-6-luna"},
    {
        variableName: "capital",
        shouldAssignVariables: true
    }
);
```

If a model is missing, sync or add it under **Settings → QuickAdd → AI Assistant → your provider**.

### `chunkedPrompt(text: string, promptTemplate: string, model: string | {name: string, provider?: string}, settings?: object): Promise<object>`
Splits `text` into chunks, runs `promptTemplate` once per chunk, and joins the
results. Use this for inputs that are too large for a single request.

**Parameters:**
- `text`: The full input text to process.
- `promptTemplate`: The prompt run for each chunk. Reference the current chunk with `{{VALUE:chunk}}`.
- `model`: Model identifier (bare or provider-qualified string, or `{name, provider?}` object), as for `prompt`.
- `settings`: (Optional) Configuration object:
  - `variableName`: Output variable name (default: "output")
  - `shouldAssignVariables`: Auto-assign to variables (default: false)
  - `modelOptions`: Provider-specific parameters. For GPT-6 Luna, use `max_completion_tokens` to limit output.
  - `showAssistantMessages`: Show AI responses in UI (default: true)
  - `systemPrompt`: Override system prompt
  - `chunkSeparator`: `RegExp` used to split `text` (default: `/\n/`)
  - `chunkJoiner`: String inserted between chunk results (default: `"\n"`)
  - `shouldMerge`: Merge small adjacent chunks up to the budget (default: `true`)
  - `maxChunkTokens`: Maximum **estimated** tokens for each chunk's text. See [Max chunk tokens](#max-chunk-tokens) below.

**Behavior:**
- Chunk sizes are estimated locally (QuickAdd no longer bundles model-specific tokenizers); the configured provider remains the source of truth for exact limits.
- A chunk larger than the budget is split near a natural boundary (paragraph, sentence, or space) so it still fits, including when `shouldMerge` is `false`.
- If the provider still rejects a prompt because the **input** exceeds its context window, that chunk is split and retried automatically. Output/completion-budget and quota errors are surfaced as-is (splitting cannot fix them).
- The prompt template is rendered through the formatter once per chunk (plus once for sizing), so side-effectful tokens such as `{{MACRO:…}}` run on every render. Avoid them inside a `chunkedPrompt` template.

**Returns:** Object with `[variableName]` (joined results) and `[variableName]-quoted`.

```javascript
const result = await quickAddApi.ai.chunkedPrompt(
    longText,
    "Summarize this section:\n{{VALUE:chunk}}",
    "gpt-6-luna",
    { variableName: "summary", chunkJoiner: "\n\n" }
);
```

#### Max chunk tokens {#max-chunk-tokens}

`maxChunkTokens` is the estimated token budget for the text inserted into
`{{VALUE:chunk}}` for each chunk. It is an option of this API call, not a
QuickAdd setting. There is no **Max chunk tokens** field anywhere in the
plugin's settings or in the Macro AI Assistant command.

The system prompt and prompt template are counted separately. Token counts are
estimated locally, and values above the selected model's estimated input budget
are capped automatically. That budget is the context window minus the system
prompt, the template, and room for the answer. When the model's context window is
unknown, `maxChunkTokens` is required.

### Give the model tools to call: `ai.agent(config)` {#tool--function-calling--aiagentconfig}

Build an **agent**: give the model a prompt and a set of *tools* (JS functions), and it
will call them in a bounded multi-step loop until it has an answer. Works across your
configured OpenAI-compatible, Anthropic, and Gemini providers.

```js
const agent = quickAddApi.ai.agent({
  model: "gpt-6-luna",
  system: "You manage an Obsidian vault. Use the tools to ground your answers.",
  tools: {
    // built-in tools, opt-in (see ai.tools.* below)
    ...quickAddApi.ai.tools.vault({ only: ["read_note", "search_notes"] }),
    // your own tool
    save_link: quickAddApi.ai.tool({
      description: "Append a URL to the reading-list note.",
      inputSchema: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
      needsApproval: true, // ask before running (the model chose the args)
      execute: async ({ url }) => {
        const file = app.vault.getAbstractFileByPath("Reading list.md");
        await app.vault.append(file, `\n- ${url}`);
        return { saved: true };
      },
    }),
  },
  maxSteps: 12, // optional; default 20
});

const { text, steps, toolCalls } = await agent.generate({
  prompt: "Summarise my notes about {{VALUE:topic}} and save any links you find.",
  assignToVariable: "summary", // optional: writes {{VALUE:summary}} for a later step
});
```

**`ai.agent(config)`** returns an Agent. Config:
- `model`: a configured model: bare name (`"gpt-6-luna"`), provider-qualified string (`"openai/gpt-6-luna"`), or `{ name, provider? }` object, as for `ai.prompt`.
- `system`: system prompt (defaults to your AI Assistant default system prompt).
- `tools`: an object map of tool name → tool (from `ai.tool()` and/or `ai.tools.*`).
- `toolChoice`: `"auto"` (default) | `"none"` | `"required"` | `{ type: "tool", toolName }`.
  Some models can't be forced to call a tool: Claude Opus 5.5 and Claude Fable 5.1 reject
  `"required"` and `{ type: "tool", toolName }`, and QuickAdd's error says so. Use
  `"auto"` and say in the prompt when the tool applies, or pass a `schema` for a fixed JSON shape.
- `stopWhen`: one or more stop conditions from `ai.stepCountIs(n)` / `ai.hasToolCall(name)`.
- `maxSteps`: step budget (default 20). The last step is always a text answer.
- `maxOutputTokens`, `modelOptions`: passed to the provider.

**`agent.generate(options)`** runs the loop and resolves to a result:
- `text`: the final assistant text.
- `object`: present **only** when you pass a `schema` (structured output, below).
- `steps`: the full transcript: `{ text, toolCalls, toolResults, finishReason }[]`.
- `toolCalls` / `toolResults`: from the last step (`input` / `output` fields, AI-SDK style).
- `usage`: `{ inputTokens, outputTokens, totalTokens }`.
- `finishReason`: `"stop" | "max-steps" | "length" | "aborted" | "context-overflow"`.

Options: `prompt` (formatted, like `ai.prompt`), `schema`, `system`/`toolChoice`/`maxOutputTokens`
(per-call overrides), `abortSignal` (an `AbortSignal` that cancels the run before its next model
turn or tool call), and `assignToVariable` (write `text` into `{{VALUE:name}}`).

QuickAdd passes tool results on whole. It shortens one, and says so in the result, only when it
would not fit the model's context window next to the answer.

The agent only holds config. Each `generate()` is independent (no retained
conversation). Reuse means reusing the config; run one `generate()` at a time per agent.

### `ai.tool(def)`

Declares a tool. `def`: `{ description, inputSchema (JSON Schema), execute, needsApproval?, readOnly?, strict? }`.

- `inputSchema` is a **JSON-Schema subset** (`type`/`properties`/`required`/`enum`/`items`).
  Unsupported keywords (`pattern`, `additionalProperties`, `$ref`, `format`, …) are rejected
  at registration so a provider can't silently drop a constraint.
- `execute(input, ctx)` runs your code with the model-chosen `input` (validated against the
  schema first). Return a string (used verbatim) or any JSON-serialisable value.
- `needsApproval` (boolean or `(args) => boolean`) asks before running. `readOnly: true` marks a
  tool that only reads, so it auto-runs under the default confirmation setting.

:::note[Confirmation needs an interactive Obsidian session]
A tool that asks for approval opens a modal and waits for it. For unattended automation (e.g.
driving QuickAdd from the CLI), give the agent only `readOnly` tools, or set **Confirm AI tool
calls** to *Never* and gate each tool with its own `needsApproval`. Otherwise the run blocks on a
dialog no one can answer.
:::

:::caution[Tools run with your script's privileges]
Tool handlers run with the same full privilege as your script (Node `require`,
`app`, the vault). The **model decides which tool to call and with what
arguments**, and note content it reads can steer that choice (indirect prompt
injection). QuickAdd never runs model-chosen arguments through the formatter.
Don't do it yourself either: never pass a tool's `input` to
`quickAddApi.format()`, `eval`, a shell, or `fetch` without validating it.
Never put secrets in a tool's description or arguments, because they are sent
to the provider. Confirmation is governed by each tool's `needsApproval` plus
the global **Confirm AI tool calls** setting (default *destructive only*).
:::

### Ready-made tools: `ai.tools.{vault, workspace, system}(options)` {#built-in-tools--aitoolsvault-workspace-systemoptions}

Opt-in groups of ready-made tools. Each returns a tool map you spread into an agent's `tools`.
Options: `{ only, exclude, prefix, allowedRoots }` (`allowedRoots` confines a group to the listed
folders).

| Group | Read-only (auto-run) | Write (asks for approval) |
|---|---|---|
| `vault` | `read_note`, `list_notes`, `search_notes`, `get_property_values` | `create_note`, `append_to_note`, `insert_under_heading` |
| `workspace` | `get_active_note`, `get_selection` | - |
| `system` | `get_date` | - |

Read tools return everything they find. For large vaults and notes the model can ask for a part:
`offset` and `limit` on the lists, `offset` and `length` on note text. A partial result carries
`nextOffset`, where the next part starts.

Write tools sanitise every model-chosen path (rejecting traversal and config dirs like `.obsidian`/
`.git`, and symlinks that escape the vault), fail rather than overwrite an existing note, and are
frontmatter-aware. There are **no ambient tools**: nothing runs unless you spread it into `tools`.

`allowedRoots` confines both groups it applies to. For `vault` it bounds the paths the model may
read or write. For `workspace` it bounds which file's content the agent can pull in: `get_active_note`
returns `active:null` and `get_selection` returns an empty string whenever the currently-open file
lives **outside** the roots, so a note you fenced off can't be surfaced into the transcript by a
model steered through injected content. (`system` ignores it, because `get_date` touches no files.) An
absent or all-blank `allowedRoots` is vault-wide, the default. Note that confinement scopes what
*these* tools expose; it is not a sandbox for an untrusted agent. Your own script's `require`/
`fetch`/`quickAddApi.utility.*` remain available, so only hand a group to an agent you trust with the
folders you grant it.

### Get a validated object back: `agent.generate({ prompt, schema })` {#structured-output--agentgenerate-prompt-schema-}

Pass a JSON schema to get a validated object back:

```js
const { object } = await quickAddApi.ai.agent({ model: "gpt-6-luna" }).generate({
  prompt: "Extract the title and tags from the selection.",
  schema: {
    type: "object",
    properties: { title: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
    required: ["title", "tags"],
  },
});
// object => { title: "...", tags: ["...", "..."] }
```

`object` is the parsed, schema-validated result (or `undefined` if the model could not produce a
match after one repair attempt). Structured output works on current models: OpenAI GPT-5.x and
GPT-6, Anthropic Claude 4.x, and Gemini 3.x. You can combine it with tools. Older models
that do not support schema-constrained output (e.g. legacy OpenAI chat models) reject the request
outright with a provider error. Use a current model rather than expecting a best-effort fallback.

:::note[OpenAI reasoning models (GPT-5.x, GPT-6, o-series)]
For GPT-6 Luna with its default reasoning effort, omit `temperature` from `modelOptions`. The agent sends no
`temperature` unless you set one, so `quickAddApi.ai.agent({ model: "gpt-6-luna" })` works as-is.

Agent turns to OpenAI's own API (`https://api.openai.com/v1`) use the Responses API, which lets
reasoning models such as GPT-5.6 and GPT-6 call tools with reasoning on. Other OpenAI-compatible
providers use Chat Completions. If a gateway there (Azure OpenAI, OpenRouter, LiteLLM, ...) rejects
a tool turn because the model reasons by default, QuickAdd retries it once with
`reasoning_effort: "none"`, unless you set `reasoning_effort` yourself. `modelOptions` keep their Chat Completions names either way:
QuickAdd sends `reasoning_effort` as `reasoning.effort` and `max_tokens` as `max_output_tokens`
on the Responses API, and sends `maxOutputTokens` as `max_completion_tokens` to reasoning models
on Chat Completions.
:::

### `getModels(): string[]`
Returns the names of every model configured under your AI providers.

**Example:**
```javascript
const models = quickAddApi.ai.getModels();
const selectedModel = await quickAddApi.suggester(models, models);
```

### `getMaxTokens(model: string | {name: string, provider?: string}): number | undefined`
Returns the model's context window in tokens, or `undefined` when neither the
provider nor you stated it. Takes the same model forms as `prompt`, and throws
if the model isn't configured.

### `estimateTokens(text: string): number`

Estimates the token count for text using QuickAdd's provider-agnostic estimator.
This is useful for rough prompt sizing, but the configured AI provider remains
the source of truth for exact context limits and usage.

**Example:**
```javascript
const text = await quickAddApi.utility.getClipboard();
const tokenCount = quickAddApi.ai.estimateTokens(text);

if (tokenCount > 4000) {
    await quickAddApi.infoDialog(
        "Text Might Be Too Long",
        `The text is estimated at ${tokenCount} tokens.`
    );
}
```

### `countTokens(text: string, model: string | {name: string}): number`
Compatibility alias for `estimateTokens`. The `model` argument (a model name or
object) is accepted for existing scripts but ignored, since QuickAdd no longer
bundles model-specific tokenizers. Prefer `estimateTokens(text)`.

### `getRequestLogs(limit?: number): Array<object>`
Returns in-memory AI request logs (newest first). `limit` defaults to 10; pass
`Infinity` for all of them.

**What each entry includes:**
- `id`: unique request id (also shown in console lifecycle logs)
- `createdAt`: timestamp
- `provider`, `endpoint`, `model`
- `systemPrompt`, `prompt` (the final sent text)
- `modelOptions`
- `status`: `pending | success | error`
- `durationMs`
- `usage` (when available)
- `errorMessage` (when failed)

**Notes:**
- Logs are stored in memory only (not persisted to vault files).
- QuickAdd keeps every request until Obsidian closes or you call `clearRequestLogs()`.

**Example:**
```javascript
const logs = quickAddApi.ai.getRequestLogs(10);
const latest = logs[0];
console.log(latest?.id, latest?.status, latest?.model);
```

### `getLastRequestLog(): object | null`
Returns the latest AI request log entry, or `null` if none exist.

### `getRequestLogById(id: string): object | null`
Returns a specific AI request log entry by id.

**Example:**
```javascript
const last = quickAddApi.ai.getLastRequestLog();
if (!last) return;

const sameRequest = quickAddApi.ai.getRequestLogById(last.id);
console.log(sameRequest?.prompt);
```

### `clearRequestLogs(): void`
Clears all in-memory AI request logs.

## Example: start a research note {#complete-example-research-assistant}

This user script asks for a topic and sources, drafts an outline with AI, and
hands everything to a Template choice named `Research note`. The template
reads the answers as `{{VALUE:topic}}`, `{{VALUE:sources}}`, and
`{{VALUE:outline}}`.

```javascript
module.exports = async (params) => {
    const { quickAddApi, variables } = params;

    const topic = await quickAddApi.inputPrompt("Research topic");
    const sources = await quickAddApi.checkboxPrompt(
        ["Web", "Papers", "Books", "Videos"],
        ["Web", "Papers"],
        "Where will you look?"
    );

    const { outline } = await quickAddApi.ai.prompt(
        `Write a short research outline for: ${topic}`,
        "gpt-6-luna",
        { variableName: "outline" }
    );

    variables.topic = topic;
    variables.sources = sources.join(", ");
    variables.outline = outline;
};
```

Put this script in a macro, then add the `Research note` Template choice as
the next step, so the template sees the variables. Escape at any prompt stops
the macro. There is no `try`/`catch` because QuickAdd already reports real
failures (see below).

## Handle cancellation and errors {#error-handling-best-practices}

A prompt has exactly two non-happy outcomes, and they are different things:

- **The user dismissed it** (Escape, Cancel, closing the dialog). The promise rejects with `MacroAbortError("Input cancelled by user")`. Let it bubble and QuickAdd stops the run quietly, which is almost always what you want.
- **Something broke** (a bug in your script, a vault error). The promise rejects with that error. Let it bubble and QuickAdd reports it once, so you get a notice and a console entry to debug from.

A prompt never resolves `undefined` to mean either of those. An empty string means the user submitted an empty answer, which is a real answer.

```javascript
module.exports = async (params) => {
    const { quickAddApi } = params;

    // The simplest correct script: no try/catch at all. A dismissal stops the
    // macro; a real failure is reported. Only catch if you need to do something
    // in between.
    const input = await quickAddApi.inputPrompt("Enter value:");
    if (input === "") return; // submitted empty on purpose

    // Process input...
};
```

If your script does need to react to a cancellation, tell the two apart by the error name:

```javascript
module.exports = async (params) => {
    const { quickAddApi } = params;

    try {
        const input = await quickAddApi.inputPrompt("Enter value:");
        // Process input...
    } catch (error) {
        if (error?.name === "MacroAbortError") {
            // The user backed out. Clean up and stop.
            return;
        }
        throw error; // a real failure - let QuickAdd report it
    }
};
```

## Field suggestions module

Access via `quickAddApi.fieldSuggestions`:

### `getFieldValues(fieldName: string, options?: object): Promise<string[]>`
Retrieves all unique values for a specific field across your vault.

**Parameters:**
- `fieldName`: The name of the field to search for
- `options`: (Optional) Filtering options:
  - `folder`: Only search in a specific folder (e.g., "daily/notes")
  - `folders`: Only search in any of these folders (OR filter)
  - `tags`: Only search in files with all of these tags (AND filter)
  - `includeInline`: Include Dataview inline fields (default: false)
  - `includeInlineCodeBlocks`: Include inline fields inside specific fenced code block types when `includeInline` is true (e.g., `["ad-note"]`)

**Returns:** Promise resolving to sorted array of unique field values

**Examples:**

Basic usage:
```javascript
// Get all status values in vault
const statuses = await quickAddApi.fieldSuggestions.getFieldValues("status");
const selected = await quickAddApi.suggester(statuses, statuses);
```

With folder filter:
```javascript
// Get project types only from projects folder
const projectTypes = await quickAddApi.fieldSuggestions.getFieldValues(
    "type",
    { folder: "projects" }
);
```

With multiple folder filters:
```javascript
// Get relation types from either goals or projects
const relationTypes = await quickAddApi.fieldSuggestions.getFieldValues(
    "type",
    { folders: ["goals", "projects"] }
);
```

With tag filter:
```javascript
// Get priorities from files tagged with both #work and #important
const priorities = await quickAddApi.fieldSuggestions.getFieldValues(
    "priority",
    { tags: ["work", "important"] }
);
```

Include inline fields:
```javascript
// Get all client names including inline fields
const clients = await quickAddApi.fieldSuggestions.getFieldValues(
    "client",
    { 
        folder: "work/projects",
        includeInline: true 
    }
);
```

Include inline fields in specific code block types:
```javascript
const ids = await quickAddApi.fieldSuggestions.getFieldValues(
    "Id",
    {
        folder: "work/projects",
        includeInline: true,
        includeInlineCodeBlocks: ["ad-note"]
    }
);
```

### `clearCache(fieldName?: string): void`
Clears cached field values, so the next `getFieldValues` call reads the vault again. QuickAdd already clears the cache when Obsidian reports a metadata change, so you rarely need this.

**Parameters:**
- `fieldName`: (Optional) Specific field to clear, or clears all if omitted

**Example:**
```javascript
// Clear cache for specific field after bulk updates
quickAddApi.fieldSuggestions.clearCache("status");

// Clear entire cache
quickAddApi.fieldSuggestions.clearCache();
```

### Example: create a task from existing values {#complete-field-management-example}

```javascript
module.exports = async (params) => {
    const { quickAddApi, variables } = params;
    const { getFieldValues } = quickAddApi.fieldSuggestions;

    const types = await getFieldValues("type", { folder: "Tasks" });
    const people = await getFieldValues("assignee", { tags: ["person"], includeInline: true });

    variables.type = await quickAddApi.suggester(types, types, "Task type", true);
    variables.priority = await quickAddApi.suggester(
        ["High", "Medium", "Low"],
        ["high", "medium", "low"],
        "Priority"
    );
    variables.assignee = await quickAddApi.suggester(people, people, "Assignee", true);

    await quickAddApi.executeChoice("Create task", variables);
};
```

Passing `true` as `allowCustomInput` lets you type a value the vault doesn't
have yet.

## See also

- [Macro choices](/docs/Choices/MacroChoice/): Using scripts in macros
- [Inline scripts](/docs/InlineScripts/): Using scripts in templates
- [Format syntax](/docs/FormatSyntax/): Template variables
- [Examples](/docs/Examples/Macro_BookFinder/): Practical implementations
