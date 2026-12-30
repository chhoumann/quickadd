---
title: One-page inputs
description: "Collect every input a choice needs in a single form, filled once, instead of one prompt at a time"
slug: docs/Advanced/onePageInputs
---

Normally QuickAdd asks for inputs one prompt at a time. Turn on one-page inputs
and it gathers everything a choice needs into a single form you fill once, then
runs. This is nicer when a choice asks for several things at once (a title, a
date, and a status, say) and you would rather see them all together than click
through them one by one.

![The one-page Provide inputs form for a New meeting note Template choice. The file name preview reads 2026-12-21 Q1 planning. Below it are a Meeting title field, a Date field set to today with its calendar, an Attendees picker holding Priya Natarajan and Jonas Berg, and a Status dropdown set to Planned](../Images/one-page-input-form-light.png)
![The one-page Provide inputs form for a New meeting note Template choice. The file name preview reads 2026-12-21 Q1 planning. Below it are a Meeting title field, a Date field set to today with its calendar, an Attendees picker holding Priya Natarajan and Jonas Berg, and a Status dropdown set to Planned](../Images/one-page-input-form-dark.png)

For a task-oriented overview of prompts in general, see
[Controlling prompts](/docs/ControllingPrompts/).

## Turn it on {#enable}

Go to **Settings → QuickAdd** and toggle **One-page input for choices**.

It works with Template, Capture, and Macro choices, including a Macro that runs
when Obsidian starts. It also works when you
[apply a template to a note](/docs/ApplyTemplateToNote/) or create a
[new note from a template](/docs/Choices/TemplateChoice/#run-without-choice).

When you run a Macro, the Templates and Captures you added to it share one
form.

Fields appear in the order the choice uses them: the day first when
[Which day](/docs/Choices/TemplateChoice/#date-origin) is **Ask each time**,
then a Capture's note picker (when it captures to a folder or a tag), a
Template's template path, folder and file name before the note content, a
Macro's steps in turn, and within each, the order they have in the format.
Step-by-step prompts group one text's fields by kind instead; see
[The order prompts appear in](/docs/ControllingPrompts/#prompt-order).

The form stops at the first step that might fill in or skip later answers:
another Macro, a Multi, a Conditional, a user script, or an AI command.
Anything after that step is asked later. Another Macro gets its own form.
QuickAdd does not guess which side of a Conditional will run.

Two Captures in a row share one form. A Capture, then a user script, then
another Capture do not share a form. You fill the first Capture now, and
the second Capture later. If the user script lists its own inputs, those still appear
on this form. See
[User scripts](#user-scripts-declare-inputs-optional).

To keep one Template or Capture off the form, set its **One-page input override**
to **Never**.

## Turn it on or off for one choice {#per-choice-override}

Template, Capture, and Macro choice builders have a **One-page input override**
dropdown that overrides the global setting for that one choice:

- **Follow global setting**: inherit the enclosing Macro's override, or use the global toggle (default).
- **Always**: force the one-page form for this choice even when it is off globally.
- **Never**: use step-by-step prompts for this choice even when it is on globally.

### Macro overrides

A Macro's override also applies to its steps, including steps that ask for inputs
later. A step's explicit **Always** or **Never** takes precedence over its Macro.
Nested Macros inherit the enclosing Macro's override unless they have their own.

### Choose or create a note

When a Template searches existing notes before creating, the one-page form includes
its note picker alongside the Macro's Capture fields. Choose an existing note or
create a new one. With **Open note**, Template fields appear only when creating.
With an [existing-note update action](/docs/Choices/TemplateChoice/#search-existing),
inputs needed by the template remain visible for the selected note. Inputs used
only in the new note's name or folder stay hidden. Switching between notes keeps
your drafts. Each Capture's anonymous `{{VALUE}}` has its own answer,
separate from the note title. Named inputs such as `{{VALUE:details}}` remain shared.

If that Template's override is **Never**, QuickAdd shows its note picker first.
After the Template finishes, remaining eligible Capture inputs appear together
in one form. Scripts and conditional steps retain their execution boundaries.

## What ends up in the form {#what-gets-collected}

QuickAdd scans the choice for placeholders and turns each one into a field:

- Placeholders in file names, templates, capture content, and capture property names: `{{VALUE}}`, `{{VALUE:name}}`, `{{VDATE:name, YYYY-MM-DD}}`, `{{FIELD:name|...}}`, and `{{FILE:folder|...}}`.
- Nested `{{TEMPLATE:path}}` includes are scanned recursively, so their prompts show up too, at the place where the template is included.
- `{{VALUE|type:multiline}}` and `{{VALUE:name|type:multiline}}` become textareas.
- `{{VALUE:name|type:number|min:1|max:10}}` becomes a bounded numeric input, and `{{VALUE:name|type:slider|min:0|max:100|step:5}}` becomes a slider plus numeric input.
- [`{{VALUE:aliases|multi}}`](/docs/FormatSyntax/#value-text-list) becomes a text box that adds each value you type as a removable chip when you press **Enter**.
- The capture target file, when you are capturing to a folder or a tag. It is a searchable picker like a [FILE input](#file-ux), and it also finds notes by their aliases. With **Create file if it doesn't exist**, typing a new name offers **Create new note: name**, as the run's picker does, and the capture creates that note. A note's name or alias picks the note instead. The picker starts empty, and the form waits for a note before it submits (QuickAdd 2.30.0 or later; earlier versions picked the first note for you).
- Inputs declared by a user script inside a macro, if the script provides them.
- A `FILE` or `FIELD` picker that holds another answer, like `{{FILE:Writing/{{VALUE:work}}/Characters}}`. It [follows that answer](#dependent-fields) in the form.

Some placeholders are asked for after you submit, unless something before them
asks for the same name. Their default or list of options comes from another
answer, a macro, the clipboard, a day you pick in the form, or, after the first
step of a Macro, the selected text, like `{{VALUE:link|default:{{CLIPBOARD}}}}`.

For [property captures](/docs/Choices/CaptureChoice/#property), a plain `VALUE`
input uses the property's Number or Checkbox widget when its type is known.
If the property or its type is not known yet, QuickAdd asks for that value after
resolving the target note and property. **Choose when capturing** also opens its
property picker at runtime.

Text, textarea, and typed-list fields support `[[` file links and `#` tags. **Peek at note**
hides the whole form while you read or select text in the open note. **Insert
selection** returns text to the last text field you focused, or the first text
field if you have not focused one.

### How dates behave in the form {#date-ux}

- Date fields accept natural language, like `today` or `next friday`.
- Short aliases work and are configurable in settings: `t` (today), `tm` (tomorrow), `yd` (yesterday).
- The field shows a formatted preview and stores a normalized `@date:ISO` value internally.

### How FIELD inputs behave {#field-ux}

- `{{FIELD:...}}` inputs suggest the values the property already has in your notes' frontmatter (plus inline `key:: value` fields with `|inline:true`).
- The field is named after the property, or after its [`|label:`](/docs/FormatSyntax/#field-label) when it has one.
- [`{{FIELD:...|link}}`](/docs/FormatSyntax/#field-link) appears as a searchable note picker. It lists the same notes in the same order as its step-by-step prompt, and shows the note you pick above the search field. The form doesn't submit until it has one. QuickAdd 2.38.0 or later; earlier versions open the picker after the form.
- `{{FIELD:...|multi}}` is not shown inline in the form yet. QuickAdd collects the rest of the form first, then opens the regular picker for that field.

### How FILE inputs behave {#file-ux}

- `{{FILE:folder}}` appears as a searchable picker in the form. Search matches the friendly note title, file name, and full vault path.
- The selected file is shown above the search field and can be removed or replaced.
- A single-select picker starts empty. Until a required one has a file, **Submit** and **Ctrl/Cmd+Enter** don't submit: a notice names the field, and the form takes you to it. Where the field accepts a typed value, picking **Create new note: name** or **Use “name”** counts as its file. QuickAdd 2.30.0 or later; earlier versions picked the first file, so an untouched form used it.
- `{{FILE:folder|multi}}` stays in the same form. Pick several files without opening a second modal, and remove the last pick by pressing Backspace in an empty search field.
- Multi-select results keep the folder's file order. File names and friendly labels containing commas are handled as complete values.

_Inline FILE pickers introduced in QuickAdd 2.21.0._

### Pickers that depend on another field {#dependent-fields}

A `FILE` or `FIELD` picker can hold another answer, such as the characters of
the work you pick in the same form:

```markdown title="Template"
---
work: "{{FIELD:work|name:work|link}}"
pov: {{FILE:Writing/Fiction/{{VALUE:work}}/Characters|label:pov|multi|link}}
---
```

- The `pov` field waits until `work` has an answer. Then it lists that work's files.
- When you change `work`, `pov` lists the new work's files. A pick stays if it is still listed. If not, it is left out, and it returns if you go back to a work that has it. This holds for every picker, with or without `|multi`.
- A value you typed yourself stays, as long as the picker accepts typed values.
- A field that depends on others comes after them in the form.
- If you submit while a field still waits, QuickAdd asks for it after the form.
- Text, date and pick-list placeholders that hold another answer, such as `{{VALUE:title|default:{{VALUE:work}}}}`, are still asked after the form.

_Requires QuickAdd 2.38.0 or later. Earlier versions ask for these after the form._

## Fields you can leave empty {#optional-fields}

A field marked with the [`|optional` flag](/docs/FormatSyntax/#optional-fields)
shows an **(optional)** badge and may be left blank. Leaving it blank stores an
intentional empty value, so the step-by-step prompt will not ask for it again
later.

- A field counts as optional only when **every** occurrence of that variable across the scanned formats is flagged.
- Optional dropdowns get a **Skip (leave empty)** entry; the first real option stays preselected.
- An optional single-file picker starts empty and submits empty unless you pick a file, like **Skip** in the step-by-step picker (QuickAdd 2.30.0 or later).
- An optional date field left blank resolves to empty. If what you typed cannot be read as a date, the field is handed to the regular step-by-step date prompt after you submit, instead of silently becoming empty.

## When the form is skipped {#skipping-the-modal}

The form only opens when it has something to ask:

- If every required input already has a value (for example, prefilled by an earlier macro step), the form does not open.
- An empty string counts as an intentional value and will not prompt again. This applies to `{{VDATE}}` too: a script-set `""` renders empty instead of re-prompting.
- For Capture choices, a non-empty editor selection prefills `{{VALUE}}` during preflight when selection-as-value is enabled.

:::note[Required date fields]
A **required** date field with a default applies the default automatically when
you leave it blank. A **required** date field left blank with no usable default
is re-asked by the step-by-step date prompt after you submit. Optional date
fields left blank stay empty.
:::

### What Cancel does {#cancel-behavior}

- Cancelling the form (Cancel button or Esc) cancels the whole run. QuickAdd does not fall back to the step-by-step prompts.
- If the form fails to open for some other reason (for example, a requirement could not be collected), QuickAdd logs a warning and runs the choice with the standard step-by-step prompts instead.

### Reserved internal variables {#internals-and-reserved-variables}

QuickAdd uses reserved variable ids prefixed with `__qa.` for internal wiring
during preflight and runtime. Capture-target flags are scoped by choice id
(`__qa.captureTargetFilePath.<choiceId>`) so two captures in one macro get two
distinct fields. The unscoped `value-__qa.captureTargetFilePath=…` flag still
satisfies a collection that has exactly one capture-target field (a lone Capture,
or a macro with one folder/tag capture). It does not satisfy two capture-target
fields at once.

These internal keys will not collide with your own variables. Avoid using the
`__qa.` prefix in your scripts.

---

## User scripts: declare inputs (optional) {#user-scripts-declare-inputs-optional}

To have a user script's inputs appear in the one-page form during preflight,
export a static `quickadd.inputs` spec alongside your default export. This is
optional and non-executing.

Example (function default export):

```js
export default async function entry(params, settings) {
  // ... your script ...
}
export const quickadd = {
  inputs: [
    { id: "project", label: "Project", type: "text", defaultValue: "Inbox" },
    { id: "due", label: "Due date", type: "date", dateFormat: "YYYY-MM-DD" },
    { id: "confidence", label: "Confidence", type: "slider", defaultValue: "50", sliderConfig: { min: 0, max: 100, step: 5 } },
    { id: "status", label: "Status", type: "dropdown", options: ["Todo","Doing","Done"] }
  ]
};
```

Example (object default export):

```js
export default {
  async entry(params, settings) {
    // ... your script ...
  }
};
export const quickadd = {
  inputs: [ { id: "topic", type: "text" } ]
};
```

Supported input fields:

- `id` (string, required)
- `label` (string)
- `type` ("text" | "number" | "textarea" | "dropdown" | "date" | "field-suggest" | "suggester" | "slider")
- `placeholder` (string)
- `defaultValue` (string, or string[] for a multi-select suggester)
- `options` (string[] for dropdown and suggester). An input whose `options` hold other values is left out of the form, and its script's `requestInputs` call asks for it.
- `displayOptions` (string[], or a function `(value, index, options) => string`, for dropdown and suggester)
- `numericConfig` (object for number: `{ min?: number, max?: number, step?: number }`)
- `sliderConfig` (object for slider: `{ min: number, max: number, step?: number }`; `min` and `max` are required, `step` defaults to `1`)
- `dateFormat` (string for date)
- `description` (string)
- `optional` (boolean: field may be left empty; shows an "(optional)" badge)
- `suggest` and `preview` (functions, for text and textarea) and `builtinSuggestions` (boolean, for text and textarea; `false` turns off QuickAdd's own `[[` and `#` suggestions). See [Suggestions and a live preview](/docs/QuickAddAPI/#input-prompt-suggestions).
- `suggesterConfig` (object for suggester: `{ allowCustomInput?: boolean, caseSensitive?: boolean, multiSelect?: boolean, returnArray?: boolean, separator?: string, renderItem?: (value, el) => void }`). See [requestInputs](/docs/QuickAddAPI/#requestinputs) for what each one does.

Field type details:

- `text`: single-line text input
- `number`: numeric input, optionally bounded by `numericConfig`
- `textarea`: multi-line text input
- `dropdown`: fixed dropdown menu (no search, must select from list)
- `date`: date input with natural language support
- `field-suggest`: vault field suggestions (uses `{{FIELD:...}}` syntax). Matches are ranked like `suggester` options.
- `slider`: bounded numeric input with a slider and editable number field. Requires `sliderConfig.min` and `sliderConfig.max`; invalid configs fall back to `number`.
- `suggester`: searchable autocomplete with custom options (allows typing custom values)
  - Matches are ranked the way Obsidian's quick switcher ranks them: an exact match first, then options that start with what you typed, then options with a word that starts with it, then options that contain it anywhere, and finally fuzzy matches. Within a group, shorter options come first. With `caseSensitive`, only options that contain the typed text in the same case are listed. Ranking needs QuickAdd 2.28.0 or later; earlier versions list matches in the order of `options`.
  - Supports multi-select mode via `suggesterConfig.multiSelect: true`
  - Multi-select: each pick shows as a chip above the search box, so an option or typed entry with a comma in it stays one pick. Enter adds the highlighted row. When nothing matches, that row is **Add “text”**. Backspace in an empty search box removes the last chip, and a chip's **×** button removes that chip. Text left in the search box when you submit is added as a pick. Suggestions stay open after each pick, without the options already picked.

## Scripts: request inputs at runtime (API) {#scripts-request-inputs-at-runtime-api}

From within a script, you can open one form that collects several inputs at
once using the QuickAdd API.

```js
export default async function entry({ quickAddApi }) {
  const values = await quickAddApi.requestInputs([
    { id: "project", label: "Project", type: "text", defaultValue: "Inbox" },
    { id: "due", label: "Due", type: "date", dateFormat: "YYYY-MM-DD" },
    { id: "confidence", label: "Confidence", type: "slider", defaultValue: "50", sliderConfig: { min: 0, max: 100, step: 5 } },
    { id: "status", label: "Status", type: "dropdown", options: ["Todo","Doing","Done"] },
    { 
      id: "tags", 
      label: "Tags", 
      type: "suggester", 
      options: ["work", "personal", "urgent"],
      placeholder: "Type to search tags..."
    },
  ]);

  // Access collected values
  const { project, due, status, tags } = values;
}
```

Pass a second `options` argument to name the form and add guidance below the
name. `title` replaces the "Provide inputs" heading, and `description` shows
below it with its line breaks kept. A blank or omitted value keeps the default.

```js
export default async function entry({ quickAddApi }) {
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
}
```

Example with dynamic options (from Dataview):

```js
export default async function entry({ quickAddApi, app }) {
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
    },
  ]);

  const { project } = values;
}
```

Example with multi-select:

```js
export default async function entry({ quickAddApi }) {
  const values = await quickAddApi.requestInputs([
    {
      id: "tags",
      label: "Select Tags",
      type: "suggester",
      options: ["#work", "#personal", "#project", "#urgent", "#review"],
      suggesterConfig: {
        multiSelect: true,
        caseSensitive: false
      },
      placeholder: "Type or select multiple tags..."
    },
  ]);

  // Result: values.tags = "#work, #project, #urgent"
  const { tags } = values;
}
```

To get the picks as an array, set `returnArray: true`. Splitting the joined string would break a pick that has a comma in it:

```js
export default async function entry({ quickAddApi }) {
  const values = await quickAddApi.requestInputs([
    {
      id: "topics",
      label: "Topics",
      type: "suggester",
      options: ["A string, with stuff after a comma", "Another string"],
      suggesterConfig: { multiSelect: true, returnArray: true },
    },
  ]);

  // Result: values.topics = ["A string, with stuff after a comma", "Another string"]
}
```

The variable holds the same array, so a later `topics: {{VALUE:topics}}` in a template's frontmatter writes a YAML list. To get one joined string with other text between picks instead of an array, remove `returnArray` (or set `returnArray: false`) and set `separator`, for example `separator: "; "`.

Behavior:

- Values already present in variables are used and not re-asked.
- Only missing inputs are prompted in the form.
- Returned values are also stored into `variables` for later steps in the macro.

---

## Good to know {#notes}

- Macro support is best-effort: user scripts can declare inputs via `quickadd.inputs`.
- Preflight may import user script modules to statically read `quickadd.inputs`. This can execute module top-level code.
- Inline scripts aren't scanned for input declarations yet.
- You can still prompt ad-hoc (for example with `inputPrompt` or a suggester); those values are treated as prefilled and skip future one-page prompts.
- Closing the `requestInputs` form without submitting rejects with `MacroAbortError("Input cancelled by user")`, which stops the macro unless you catch it.
