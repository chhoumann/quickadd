<p align="center"><a href="https://quickadd.obsidian.guide"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chhoumann/quickadd/850b05e5132ed5245313fb2d73d80d4cab57ffbe/docs/readme/hero-dark.svg"><img src="docs/readme/hero-light.svg" width="880" alt="QuickAdd. One hotkey from thought to note."></picture></a></p>

<p align="center"><a href="https://community.obsidian.md/plugins/quickadd">Install</a>&nbsp;· <a href="https://quickadd.obsidian.guide/docs/">Documentation</a>&nbsp;· <a href="https://quickadd.obsidian.guide/docs/Examples/">Examples</a>&nbsp;· <a href="https://github.com/chhoumann/quickadd/discussions">Discussions</a>&nbsp;· <a href="https://github.com/chhoumann/quickadd/releases">Changelog</a></p>

QuickAdd is an [Obsidian](https://obsidian.md) plugin that puts the things you do over and over on a hotkey. Log a line to your daily note, create a note from a template, or run a whole routine, without breaking off from what you're doing.

<p align="center"><img src="assets/readme-hero.gif" alt="Running QuickAdd: one hotkey adds a timestamped line to today's daily note, then creates a meeting note from a template" width="880"></p>

## Get started

1. In Obsidian, open **Settings → Community plugins**, search for QuickAdd, then install and enable it.
2. In **Settings → QuickAdd**, click **New choice** and pick **Capture**. In **Capture to**, enter `Inbox.md`. Turn on **Create file if it doesn't exist**. In **Capture format**, enter `- {{DATE:HH:mm}} {{VALUE}}`.
3. Click the lightning icon next to your choice to add it to the command palette (on mobile, tap ⋮&nbsp;→&nbsp;**Enable in command palette**). Then give it a hotkey in **Settings → Hotkeys**.

Press the hotkey, type `Call Sam back`, and `Inbox.md` gets `- 14:32 Call Sam back`.

The [getting started guide](https://quickadd.obsidian.guide/docs/) walks through this with pictures. Using Templater? See [Coming from Templater](https://quickadd.obsidian.guide/docs/ComingFromTemplater/).

## What you can build

Each workflow you set up is called a **choice**. There are four kinds:

- **[Template](https://quickadd.obsidian.guide/docs/Choices/TemplateChoice/)** creates a note from a template, with its name, folder, and properties filled in.
- **[Capture](https://quickadd.obsidian.guide/docs/Choices/CaptureChoice/)** adds text to a note without opening it.
- **[Macro](https://quickadd.obsidian.guide/docs/Choices/MacroChoice/)** runs several steps in a row: other choices, Obsidian commands, scripts, and AI prompts.
- **[Multi](https://quickadd.obsidian.guide/docs/Choices/MultiChoice/)** groups choices into a folder in the QuickAdd menu.

Start small and add steps when you need them. These four go from one line to a full routine:

- **Simple:** [catch a thought](https://quickadd.obsidian.guide/docs/Examples/Capture_QuickInbox/) in your inbox note.
- **Medium:** [start a meeting note](https://quickadd.obsidian.guide/docs/Examples/Template_MeetingNotes/) that is named, dated, and filed.
- **Multi-step:** [look up a book](https://quickadd.obsidian.guide/docs/Examples/Macro_BookFinder/) online and get a note with its cover and details.
- **Full workflow:** [shut down the day](https://quickadd.obsidian.guide/docs/Examples/Macro_DailyShutdown/), which closes today's note, moves open tasks to tomorrow, and logs the numbers.

<p align="center"><a href="https://quickadd.obsidian.guide/docs/Examples/Macro_BookFinder/"><img src="docs/readme/book-note.png" alt="A book note QuickAdd created in Obsidian, with author, year, and page count properties and the cover" width="436"></a>&nbsp;<a href="https://quickadd.obsidian.guide/docs/Examples/Macro_DailyShutdown/"><img src="docs/readme/shutdown-form.png" alt="A QuickAdd form in Obsidian titled Shut down the day, asking for the best part of today, energy, and which tasks move to tomorrow" width="436"></a></p>

All [example workflows](https://quickadd.obsidian.guide/docs/Examples/) are packages. Copy one, click **Import package…** in QuickAdd's settings, and paste. The [import guide](https://quickadd.obsidian.guide/docs/Choices/Packages/) shows each step with pictures.

## Placeholders

Placeholders fill in the details each time a choice runs. [Format syntax](https://quickadd.obsidian.guide/docs/FormatSyntax/) lists all of them.

| You write | You get |
| --- | --- |
| `- {{DATE:HH:mm}} {{VALUE}}` | `- 14:32 Call Sam back` |
| `Meetings/{{DATE:YYYY-MM-DD}} {{VALUE:Topic}}` | `Meetings/2026-11-11 Budget` |
| `Due {{VDATE:due,ddd D MMM}}` | `Due Fri 13 Nov`, after you type "friday" |
| `project: {{FIELD:project}}` | A pick from the `project` values your notes already use |

## When you need more

- **Forms:** collect every input on [one page](https://quickadd.obsidian.guide/docs/Advanced/onePageInputs/), with dropdowns, date pickers, and sliders.
- **Scripts:** run your own JavaScript as [user scripts](https://quickadd.obsidian.guide/docs/UserScripts/), and call the [QuickAdd API](https://quickadd.obsidian.guide/docs/QuickAddAPI/) from scripts, Templater, or other plugins.
- **Triggers:** run choices from [`obsidian://quickadd` links](https://quickadd.obsidian.guide/docs/Advanced/ObsidianUri/), Apple Shortcuts, [launchers and schedulers](https://quickadd.obsidian.guide/docs/Advanced/TriggerQuickAddFromOutsideObsidian/), or the [Obsidian CLI](https://quickadd.obsidian.guide/docs/Advanced/CLI/).
- **AI:** send prompts to OpenAI, Anthropic, Gemini, or any OpenAI-compatible provider, including local models, with the [AI Assistant](https://quickadd.obsidian.guide/docs/AIAssistant/). AI features stay off until you [turn them on](https://quickadd.obsidian.guide/docs/Settings/#ai--online).

QuickAdd works on desktop and mobile. The Obsidian CLI is desktop-only.

AI assistants can read the docs at [llms.txt](https://quickadd.obsidian.guide/llms.txt) or through the MCP server at `https://quickadd.obsidian.guide/mcp`.

## Help and contributing

- Ask questions and share workflows in [Discussions](https://github.com/chhoumann/quickadd/discussions).
- Report bugs and request features in [Issues](https://github.com/chhoumann/quickadd/issues).
- Report security problems privately, as described in the [security policy](SECURITY.md).
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start on code: comment on the issue you want to work on and wait for a go-ahead.

If QuickAdd saves you time, you can [buy me a coffee](https://buymeacoffee.com/chhoumann).

[MIT license](LICENSE)
