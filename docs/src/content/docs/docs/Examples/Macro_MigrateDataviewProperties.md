---
title: Migrate Dataview properties to frontmatter
description: Migrate inline Dataview properties to YAML frontmatter with wikilink-aware comma handling and selective property lists
slug: docs/Examples/Macro_MigrateDataviewProperties
sidebar:
  label: "Migrate Dataview properties"
package: migrate-dataview-properties
---

This macro moves inline Dataview fields (`Name:: value`) in the active note
into YAML frontmatter, where Obsidian shows them as properties. Commas inside
wikilinks stay put, so `[[Note, with comma]]` is one value.

Run it on a note like this:

```markdown
Reference:: [[2025-10-12 - Sun Oct 12]]
Related:: [[Agentic Engineering|Agentic coding]], [[Note, with comma]]
Tags:: #project, #important
```

and the note ends up with this frontmatter, and the three inline lines are gone
from the body:

```markdown
---
Reference: "[[2025-10-12 - Sun Oct 12]]"
Related:
  - "[[Agentic Engineering|Agentic coding]]"
  - "[[Note, with comma]]"
tags:
  - "project"
  - "important"
---
```

`Tags` becomes `tags` and loses its `#` signs, because that is how Obsidian
stores tags in frontmatter.

## Installation

Imported the package above? The script and the **Migrate Dataview properties**
macro are already in place, set to migrate only `Reference, Related`. Skip to
[Configuration](#configuration) to pick your properties.

1. Download <a href="/scripts/migrateDataviewToFrontmatter.js" download>migrateDataviewToFrontmatter.js</a> and save it in your vault, for example in `scripts/`. Keep the `.js` extension, and don't put it inside `.obsidian`, because QuickAdd ignores scripts there.
2. In **Settings → QuickAdd**, click **New choice** → **Macro**. The Macro Builder opens. Click its name at the top to rename it, for example to `Migrate properties`.
3. Add the script to the macro's command list.
4. Click the gear next to the script command to set its options.

## Configuration

**Migrate All Properties** (toggle, off by default) migrates every inline field
in the note, whatever its name. Leave it off to migrate only the fields you
list.

**Properties to Migrate** (text, default `Reference, Related`) is a
comma-separated list of field names. Names match case-insensitively. The list
is ignored while **Migrate All Properties** is on, and an empty list falls back
to `Reference, Related`.

## Usage

Open a note with inline fields and run the macro from the command palette, the
QuickAdd picker, or a hotkey. The script adds the fields to the frontmatter,
removes the inline lines from the body, and shows a notice listing what it
migrated.

A field with one value becomes a text property. A field with several
comma-separated values becomes a list. Extra blank lines left behind in the
body are cleaned up.

## Examples

### Migrate only some fields

With **Properties to Migrate** set to `Reference, Related`:

```markdown title="Before"
# My Note

Reference:: [[2025-10-12 - Sun Oct 12]]
Related:: [[Agentic Engineering|Agentic coding]]
Author:: John Doe
Status:: In Progress
```

```markdown title="After"
---
Reference: "[[2025-10-12 - Sun Oct 12]]"
Related: "[[Agentic Engineering|Agentic coding]]"
---

# My Note

Author:: John Doe
Status:: In Progress
```

`Author` and `Status` weren't on the list, so they stay inline.

### Migrate every field

With **Migrate All Properties** on:

```markdown title="Before"
# Project Notes

Reference:: [[Main Document]]
Related:: [[Doc A]], [[Doc B]]
Author:: John Doe
Status:: In Progress
Priority:: High
```

```markdown title="After"
---
Reference: "[[Main Document]]"
Related:
  - "[[Doc A]]"
  - "[[Doc B]]"
Author: "John Doe"
Status: "In Progress"
Priority: "High"
---

# Project Notes
```

### Merge with frontmatter the note already has

Existing values are kept, new ones are added, and duplicates are dropped:

```markdown title="Before"
---
tags:
  - existing-tag
Reference: "[[Existing Reference]]"
---

# My Note

Tags:: #new-tag, #another-tag
Reference:: [[New Reference]]
Related:: [[Some Link]]
```

```markdown title="After"
---
tags:
  - existing-tag
  - new-tag
  - another-tag
Reference:
  - "[[Existing Reference]]"
  - "[[New Reference]]"
Related: "[[Some Link]]"
---

# My Note
```

A field name matches an existing property in any case, so `reference::` merges
into `Reference`. Other reserved properties such as `aliases` and `cssclasses`
are copied as written. See Obsidian's
[Properties documentation](https://help.obsidian.md/Editing+and+formatting/Properties)
for how Obsidian treats them.

## Before a bulk migration

Try the macro on a copy of a note first, and commit your vault if you use Git.
Start with a short property list before you turn on **Migrate All
Properties**.

The script writes the frontmatter with `processFrontMatter`, then rewrites the
body in a separate `app.vault.process` call. If another device or window adds
a new inline field to the same note between those two steps, that field can be
removed from the body without reaching the frontmatter. Don't run the macro on
a note that is being edited or synced at the same moment.

## Troubleshooting

### A field isn't migrated

- Check the spelling in **Properties to Migrate**.
- The field must use two colons: `Name:: value`.
- Lines inside fenced code blocks (` ``` ` or `~~~`), inline code, and task checkboxes are skipped on purpose. That holds for fences at the top level, inside blockquotes, and inside list items.

### A line in an indented code block was migrated

The script doesn't detect 4-space *indented* code blocks. Telling one apart
from an indented list item needs more context than a line-by-line scan has, and
Dataview does read an indented inline field under a list. Use a fenced code
block for code you want to keep as it is.

### Commas split a value

Check that every wikilink opens with `[[` and closes with `]]`. An unmatched
bracket makes the script treat the following commas as separators.

## Related

- [QuickAdd API reference](/docs/QuickAddAPI/)
- [User scripts](/docs/UserScripts/)
- [`processFrontMatter` in the Obsidian API](https://docs.obsidian.md/Reference/TypeScript+API/FileManager/processFrontMatter)
