---
title: Link and tag suggestions
description: "Type # for tags or [[ for files, headings, and blocks right inside QuickAdd prompts, and pick one with the arrow keys"
slug: docs/SuggesterSystem
---

When a QuickAdd prompt asks you for text, you don't have to type a file name or
tag from memory. Start typing a trigger like `[[` and QuickAdd shows a
searchable list of matches, exactly like Obsidian's own link and tag
autocomplete. Pick one, and QuickAdd drops it in where you were typing.

![The QuickAdd suggester listing files after typing two square brackets](./Images/suggester-file-search-light.png)
![The QuickAdd suggester listing files after typing two square brackets](./Images/suggester-file-search-dark.png)

## What you can search for {#special-search-modes}

Type one of these triggers anywhere in a prompt:

| Type this | To search |
| --- | --- |
| [`#`](#tag-search) | Every tag in your vault |
| [`[[`](#file-search) | Every file in your vault |
| [`[[#`](#heading-search) | Every heading in your vault |
| [`[[#^`](#block-reference-search) | A specific block |

:::note[Where the triggers work]
The `#` and `[[` triggers work in QuickAdd's single-line and multi-line input
prompts, and in text and textarea fields on the
[one-page input form](/docs/ControllingPrompts/#one-form-instead-of-many-prompts).
Field and pick-list widgets keep their own inline suggestions. The
[math prompt](/docs/FormatSyntax/#mvalue) (`{{MVALUE}}`) suggests LaTeX
commands instead. A script can turn the triggers off for its own prompts with
[`builtinSuggestions: false`](/docs/QuickAddAPI/#input-prompt-suggestions).
:::

### Search your tags: `#` {#tag-search}

Type `#` to search every tag in your vault, then pick one.

### Search your files: `[[` {#file-search}

Type `[[` to search every file in your vault. A file shows its name, or the
alias you matched, with its path beside it. Links to notes that don't exist yet
are listed too, marked **Unresolved link**.

#### Search a nearby folder: `./` and `../` {#relative-path-navigation}

Narrow a file search to a folder near the current note:

- `./` searches the folder the current note is in.
- `../` searches the parent folder.

### Jump to a heading: `[[#` {#heading-search}

Type `[[#` to search every heading in your vault and link straight to it.

### Link a specific block: `[[#^` {#block-reference-search}

Type `[[#^` to find and link an individual block.

## Keyboard shortcuts {#keyboard-shortcuts}

You can drive the suggester entirely from the keyboard:

| Key | Action |
| --- | --- |
| `↑` / `↓` | Move up and down through the suggestions |
| `Enter` or `Tab` | Pick the highlighted suggestion |
| `Escape` | Close the suggester without picking |

The list wraps around: pressing `↓` on the last item jumps back to the first.
