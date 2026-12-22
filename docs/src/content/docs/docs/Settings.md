---
title: Settings
description: What every QuickAdd setting does and the effect of turning it on, from choices and input behavior to templates, AI, notifications, and choice icons
slug: docs/Settings
---

Settings are grouped here the way the QuickAdd settings tab groups them. Open the tab from Obsidian's **Settings → Community plugins → QuickAdd** (or **Settings → QuickAdd**); changes save as you make them.

## Choices & packages {#choices--packages}

![The Choices & packages section of QuickAdd settings. The choice list shows Add to journal, Add task to inbox, and New meeting note, the Projects and Reading folders expanded with their choices, then New person, Open daily note, and Weekly review. Hovering Add to journal shows its row actions. Below the list are the New folder and New choice buttons and the Export package… and Import package… buttons](./Images/settings-choices-and-packages-light.png)
![The Choices & packages section of QuickAdd settings. The choice list shows Add to journal, Add task to inbox, and New meeting note, the Projects and Reading folders expanded with their choices, then New person, Open daily note, and Weekly review. Hovering Add to journal shows its row actions. Below the list are the New folder and New choice buttons and the Export package… and Import package… buttons](./Images/settings-choices-and-packages-dark.png)

- **Choices**: build and organize your QuickAdd choices. This is the main list you add to, reorder, and configure. Click the gear on a choice's row (on a phone, **⋮** → **Configure**) to open its settings as a page of this window; going back or closing Settings saves them (QuickAdd 2.30.0 or later; earlier versions open a dialog). See [Template choices](/docs/Choices/TemplateChoice/), [Capture choices](/docs/Choices/CaptureChoice/), [Macro choices](/docs/Choices/MacroChoice/), and [Multi choices](/docs/Choices/MultiChoice/).
- **Packages**: share a set of choices with someone else, or bring theirs in. Use **Export package…** to bundle your choices into a file, and **Import package…** to add someone else's. See [Import and share packages](/docs/Choices/Packages/).

## Input {#input}

- **Use multi-line input prompt**: get a large text box for text prompts instead of a single line, so you can write several lines at once. Multi-line prompts submit with Ctrl/Cmd+Enter, and plain Enter adds a newline. See [Controlling prompts](/docs/ControllingPrompts/#submit-keys).
- **One-page input for choices**: answer all of a choice's questions in one form up front, instead of one prompt after another. Works with Template, Capture, and Macro choices. Each choice can [override this individually](/docs/Advanced/onePageInputs/#per-choice-override). See [One-page inputs](/docs/Advanced/onePageInputs/) and [Controlling prompts](/docs/ControllingPrompts/).

## Template folders {#template-folders}

Tell QuickAdd where your templates live, so it can suggest them when you configure a choice. Click **Add folder** and pick a folder from the list. Once you have one, add more with the **+** button next to the heading (on phones, the **Add folder** row below the list); remove one with the **×** on its row. Add as many folders as you like. Leaving the list empty suggests every template file in the vault, but it also removes the **New note from template** launcher row, and the command of the same name will only point you back here until a folder is configured.

## Notifications {#notifications}

- **Announce updates**: see what changed when a new version installs, including new features, demo videos, and bug fixes. Choose *Every release*, *Feature releases* (default; new features and breaking changes, not bug-fix-only releases), or *Never*.
- **Show capture notifications**: get a confirmation that a capture landed. When on, QuickAdd shows a notice after content is captured successfully.

## AI & online {#ai--online}

- **Disable AI & online features**: stop the plugin from reaching external providers like OpenAI. This blocks plugin features such as the AI Assistant from making those requests. User scripts can still run arbitrary code, including contacting external providers, so this setting does not affect them. It is on by default. Turn it off to use the [AI Assistant](/docs/AIAssistant/).
- **AI Assistant**: appears once AI features are on, and opens the page where you add providers and set the **Default model**, **Prompt template folder**, **Show assistant**, **Confirm AI tool calls**, and **Default system prompt**. See [AI Assistant reference](/docs/AIAssistant/#settings-semantics).

## Appearance {#appearance}

- **Show icon in sidebar**: add the QuickAdd icon to the sidebar ribbon for one-click access. Off by default. Requires a reload to take effect.

## Advanced {#advanced}

Settings most vaults never change are on the **Advanced** page, the last entry in the QuickAdd tab. Settings search finds them there too. The page is new in QuickAdd 2.30.0; earlier versions show these settings on the main tab, under the same section names.

### Choice picker {#choice-picker}

The choice picker is the list you see when you run **QuickAdd: Run**.

![The QuickAdd choice picker searching for "new": root choices New person and New meeting note, followed by New book note from the Reading folder and New project from the Projects folder, each nested match labelled with its folder](./Images/choice-picker-nested-search-light.png)
![The QuickAdd choice picker searching for "new": root choices New person and New meeting note, followed by New book note from the Reading folder and New project from the Projects folder, each nested match labelled with its folder](./Images/choice-picker-nested-search-dark.png)

- **Search nested choices**: find a choice even when it lives inside a folder. When on, searching also matches choices nested in folders and shows their path. A nested match can rank above a same-level one. Turn it off to search only the level you have open.
- **"New note from template" in the launcher**: decide where the "create a note from a template" row sits in the picker, so you can make a note from any template without building a dedicated Template choice. *Bottom* (default) keeps your most-used choice in the first slot, *Top* makes the template row first, and *Hidden* removes it. The row only appears once you have a [template folder](#template-folders) configured. The **New note from template** command is always in the command palette, but it needs a configured folder too. Without one, it shows a notice and opens these settings.

### Input {#advanced-input}

- **Use editor selection as default Capture value**: let a Capture reuse text you already have highlighted. When on, Capture uses the current editor selection as `{{VALUE}}` and may skip the prompt entirely. When off, Capture always asks for `{{VALUE}}`. Individual Capture choices can override this.
- **Name pasted images after the note title**: name clipboard images after the destination note instead of `Clipboard image YYYY-MM-DD HH.MM.SS`. Applies when you paste an image into a prompt whose answer lands in note content, and when Capture's `{{CLIPBOARD}}` falls back to an image. If the destination is not known yet, QuickAdd keeps the timestamp name. Duplicate names follow Obsidian's attachment folder setting. Off by default.
- **Persist input prompt drafts**: don't lose what you typed if you close a prompt by accident. When on, a closed prompt keeps its draft and restores it when you reopen. Drafts last only for the current session.
- **Date aliases**: set your own shortcodes for natural-language dates, so typing `tm` in a date prompt means `tomorrow`. Write one per line as `alias = phrase`, for example `tm = tomorrow`. **Reset to defaults** restores the built-in aliases.

### Notifications {#advanced-notifications}

- **Show input cancellation notifications**: get a notice when you dismiss a prompt without submitting. Turn it off to avoid the extra notice every time you cancel a prompt.

### Properties {#properties}

- **Convert string front matter variables to typed properties (Beta)**: also turn text values into typed properties. A comma or bullet-list string becomes a List, `"42"` becomes a Number, and `"true"` becomes a Checkbox. Off by default, because it guesses from the text and can have edge cases. Lists and objects from scripts are written as proper properties with or without it. See [Template property types](/docs/TemplatePropertyTypes/).

### Global variables {#global-variables}

- **Global variables**: define reusable snippets once and drop them in anywhere QuickAdd formatting is supported. These are vault-scoped. See [Global variables](/docs/GlobalVariables/).

### Obsidian URI {#obsidian-uri}

- **Allow URI x-callback-url**: let an `obsidian://quickadd` link report its result back to whoever launched it. Off by default, because the callback URL is set by whoever creates the `obsidian://` link and a successful callback can carry the affected note's vault path. When on, an `obsidian://quickadd` URI may open a callback URL (`x-success` / `x-error` / `x-cancel`) after a Template or Capture choice finishes, sending the outcome and, on success, the note's vault path and URL to that callback. Only `shortcuts:` and `obsidian:` callback URLs are permitted. See [Obsidian URI](/docs/Advanced/ObsidianUri/).

## Commands {#commands}

QuickAdd adds these commands to the command palette. Give any of them a hotkey
in Obsidian's **Settings → Hotkeys**.

| Command | What it does |
| --- | --- |
| **QuickAdd: Run** | Opens the choice picker. |
| **QuickAdd: New note from template** | Lists the templates in your [template folders](#template-folders) and creates a note from the one you pick. |
| **QuickAdd: Apply template to active note** | Applies a template to the open note. See [Apply template to note](/docs/ApplyTemplateToNote/). |
| **QuickAdd: Open settings** | Opens the QuickAdd settings tab. |
| **QuickAdd: Open AI Assistant settings** | Opens the [AI Assistant](/docs/AIAssistant/) page. |
| **QuickAdd: Return to prompt** | Brings back a prompt you hid with [Peek at note](/docs/ControllingPrompts/#peek). Only available while a peek is open. |

Each choice can also get its own command, named after the choice. Turn it on
with the ⚡ button on the choice's row.

## Choice icons {#choice-icons}

- **Automatic choice icons**: QuickAdd gives each choice type a default [Lucide](https://lucide.dev) icon: `file-text` for Template, `pencil` for Capture, `terminal` for Macro, and `folder` for Multi. These show in the QuickAdd launcher, inside Multi choice pickers, and on registered commands in the command palette and mobile editing toolbar.
- **Override a choice's icon**: give a single choice its own icon. Open the choice's configuration and set **Icon** to any Lucide icon id (for example `star`); leave it empty to fall back to the choice type default. Icons take the active Obsidian theme's color; QuickAdd does not set per-choice icon colors.

_Choice icons introduced in QuickAdd 2.14.0._
