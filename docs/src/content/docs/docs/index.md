---
title: Getting started
description: "Get started with QuickAdd: install it, pick between Template, Capture, Macro, and Multi choices, and build your first workflow"
slug: docs
---

QuickAdd puts the things you do over and over in Obsidian on a hotkey: logging a
line, creating a note from a template, or running several steps in a row.

There are two quick ways in:

- **Build one yourself.** Your [first workflow](#first-workflow) takes about a minute.
- **Import one that works.** Pick an [example](/docs/Examples/), copy it, and
  [paste it in](/docs/Choices/Packages/#install-an-example).

## Install QuickAdd

1. In Obsidian, open **Settings → Community plugins** and click **Browse**.
2. Search for **QuickAdd**, then install and enable it.

No plugin browser? Follow [manual installation](/docs/ManualInstallation/).

## Choose the right choice type

A **choice** is one workflow you have set up. There are four types:

| You want to | Use a |
| --- | --- |
| Create a note from a template | [Template](/docs/Choices/TemplateChoice/) |
| Add text to a note without opening it | [Capture](/docs/Choices/CaptureChoice/) |
| Run several steps in a row | [Macro](/docs/Choices/MacroChoice/) |
| Group choices in a folder | [Multi](/docs/Choices/MultiChoice/) |

Not sure? Start with a Capture or a Template. You can put either one inside a
Macro later.

## First workflow

Build a capture that adds a timestamped line to your daily journal. It takes
about a minute.

1. Open **Settings → QuickAdd**, click **New choice**, and pick **Capture**. Its
   settings open right away, as a page of the settings window.
2. Set **Name** to `Add to journal`. (Before QuickAdd 2.30.0, the settings open
   in a dialog; click the name at the top to rename it.)
3. Set **Capture to** to `Journal/{{DATE}}.md`, the note today's entries land in.
4. Turn on **Create file if it doesn't exist**, so the first capture of the day
   creates today's note instead of stopping with a "Target file missing" notice.
5. In **Capture format**, enter `- {{DATE:HH:mm}} {{VALUE}}`, the shape
   of one entry. (Before QuickAdd 2.30.0, turn on the **Capture format**
   toggle first.)
6. Close the settings. Open the command palette (Ctrl/Cmd+P), run
   **QuickAdd: Run**, pick `Add to journal`, and type your entry.

QuickAdd writes a line like `- 09:42 Standup moved to Wednesday` to the top of
today's journal note, without opening it.

![Running QuickAdd: Run from the command palette, picking Add to journal, typing "Standup moved to Wednesday", and the timestamped line appearing at the top of today's journal note](./Images/getting-started-add-to-journal.gif)

Once it works the way you want, click the ⚡ icon next to the choice to add it
to the command palette, then give it a hotkey in Obsidian's **Settings →
Hotkeys**.

`{{DATE}}` and `{{VALUE}}` are placeholders that QuickAdd fills in on every run.
There are more for links, the clipboard, and lists, all in
[format syntax](/docs/FormatSyntax/). While you type an entry, `[[` and `#`
[suggest notes and tags](/docs/SuggesterSystem/) from your vault.

<a id="common-paths"></a>
<a id="i-want-examples-first"></a>
<a id="i-want-to-automate-with-scripts"></a>
<a id="i-want-to-call-quickadd-from-outside-obsidian"></a>

## Where to go next

- **More workflows to copy:** [All examples](/docs/Examples/)
- **Everything placeholders can do:** [Format syntax](/docs/FormatSyntax/)
- **Your own JavaScript:** [Scripting overview](/docs/Advanced/ScriptingGuide/)
- **Shortcuts, launchers, and schedules:** [Trigger QuickAdd from outside Obsidian](/docs/Advanced/TriggerQuickAddFromOutsideObsidian/)
- **Moving over from Templater:** [Coming from Templater](/docs/ComingFromTemplater/)
