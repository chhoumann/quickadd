---
title: Import and share packages
description: Import a ready-made QuickAdd workflow in four steps with pictures, review what it does first, and export your own choices to share
slug: docs/Choices/Packages
---

A package is a whole QuickAdd workflow in one piece of text: its choices,
macros, scripts, and templates. Paste one in and it is set up. Nothing is
written until you have seen what it adds.

## Import an example in four steps {#install-an-example}

Every [example](/docs/Examples/) page has a **Get this workflow** card at the
top.

### 1. Copy the package

Check **You need** on the card, then click **Copy package** <b class="mark">A</b>.

![The Get this workflow card on an example page, with the Copy package button marked A](../Images/import/1-copy-light.png)
![The Get this workflow card on an example page, with the Copy package button marked A](../Images/import/1-copy-dark.png)

### 2. Open the import screen

In Obsidian, open **Settings** and pick **QuickAdd** <b class="mark">B</b> in the sidebar.

![Obsidian's settings, with QuickAdd marked B at the bottom of the sidebar](../Images/import/2a-settings-light.png)
![Obsidian's settings, with QuickAdd marked B at the bottom of the sidebar](../Images/import/2a-settings-dark.png)

Click **Import package…** <b class="mark">C</b> in the **Packages** row.

![QuickAdd's settings, with the Import package button in the Packages row marked C](../Images/import/2b-packages-light.png)
![QuickAdd's settings, with the Import package button in the Packages row marked C](../Images/import/2b-packages-dark.png)

Don't see it? Update QuickAdd, then open its settings again.

### 3. Paste

Paste into the box <b class="mark">D</b>. A line under it confirms what QuickAdd found.

![The import screen with a package pasted into the box marked D. Below it: Version 2.29.0, 2 choices, 1 file](../Images/import/3-paste-light.png)
![The import screen with a package pasted into the box marked D. Below it: Version 2.29.0, 2 choices, 1 file](../Images/import/3-paste-dark.png)

### 4. Review and import

QuickAdd lists what the package can do and which choices it adds. A script always
shows up in red, because it can change your vault.

![What this package can do lists a script and a command. Choices lists Brain dump and Brain dump entry, each set to Import](../Images/import/4a-review-light.png)
![What this package can do lists a script and a command. Choices lists Brain dump and Brain dump entry, each set to Import](../Images/import/4a-review-dark.png)

If there is a script, click **View contents** <b class="mark">E</b> to read it.

![The Files section, with View contents marked E under brainDump.js](../Images/import/4b-script-light.png)
![The Files section, with View contents marked E under brainDump.js](../Images/import/4b-script-dark.png)

If you trust it, tick the box <b class="mark">F</b> and click **Import package** <b class="mark">G</b>.
Without a script, there is no box to tick.

![The script is now marked Reviewed, the trust box is ticked and marked F, and the Import package button is marked G](../Images/import/4c-confirm-light.png)
![The script is now marked Reviewed, the trust box is ticked and marked F, and the Import package button is marked G](../Images/import/4c-confirm-dark.png)

That's it. The new command is in the command palette straight away:

![The command palette with brain typed in and QuickAdd: Brain dump at the top](../Images/import/5-run-light.png)
![The command palette with brain typed in and QuickAdd: Brain dump at the top](../Images/import/5-run-dark.png)

Some workflows need one more thing, such as a folder name or an API key. The
card lists it under **How to import it**, in **After importing**. Packages never
contain keys or tokens. QuickAdd's own secret fields keep yours in Obsidian's
secret storage rather than in `data.json`.

:::tip[Your browser blocked copying?]
The card opens the package with everything selected, so you can copy it from
there. **View JSON** shows the same text at any time.
:::

### Import a newer version later {#import-again}

Importing the same package again offers **Overwrite** for the choices you
already have. Overwriting replaces your changes to them. Pick **Skip** for
anything you want to keep.

## Choose what to import {#import-a-package}

A package you got from someone else imports the same way: paste the whole
contents of its `.quickadd.json` file. Before you click **Import package**, you
can change what happens to each part.

1. Under **Choices**, pick an action for each choice:
   - **Import** adds a choice that isn't in your vault yet. It is offered only
     for those (QuickAdd 2.30.0 or later; earlier versions also offer it for a
     choice you already have, and it replaces that choice).
   - **Overwrite** keeps the original ID and replaces the existing choice. It
     is offered only for choices already in your vault.
     Overwriting a folder keeps the choices inside it that you skipped or
     added yourself.
   - **Duplicate** copies the choice with new IDs so you can keep both versions.
   - **Skip** leaves the choice untouched.
2. Under **Files**, each bundled file is grouped as **Added** or **Will
   overwrite**. Choose **Write**, **Overwrite**, or **Skip** per file, and adjust
   the destination path if you want it saved elsewhere (templates default to your
   QuickAdd template folder when one is set). QuickAdd updates the imported
   choices to reference the new locations.
3. If the package runs code, tick the acknowledgement, then click **Import
   package**. The choices list updates immediately and a notice summarises what
   changed. The package's commands are in the command palette right away, with
   no reload. Importing doesn't run a startup macro; it first runs the next time
   Obsidian starts or you reload QuickAdd.

:::note
QuickAdd rebuilds your choice hierarchy from the stored parent IDs and path
hints. If it cannot find the original parent (for example, the destination
vault does not contain the same multi-choice folder), the imported choice lands
at the root and a warning is logged.
:::

## Review what a package can do {#review-what-a-package-can-do}

Importing a package can run scripts and macros that have full access to your
vault and the network, so the import screen treats it as a trust decision: it
makes everything visible **before** anything is written.

### What the package can do to your vault {#capability-summary}

A **What this package can do** panel lists the package's capabilities, ranked by
how much they can affect your vault:

![The import screen for a package. What this package can do lists a SCRIPT row for the Weekly review macro's script, a COMMAND row, and an OVERWRITES row for two files. Choices lists Reading, Weekly review, New book note, and Add to reading list, each set to Import. Files lists weekly-review.js and Book.md under Will overwrite](../Images/package-import-review-light.png)
![The import screen for a package. What this package can do lists a SCRIPT row for the Weekly review macro's script, a COMMAND row, and an OVERWRITES row for two files. Choices lists Reading, Weekly review, New book note, and Add to reading list, each set to Import. Files lists weekly-review.js and Book.md under Will overwrite](../Images/package-import-review-dark.png)

- **Runs custom JavaScript**: a user script, a script-mode condition, or an [inline `js quickadd` fence](/docs/InlineScripts/) written into a choice's settings, such as a Capture format. Each runs arbitrary code; open **View code** on a choice to read the code in its settings.
- **Runs on startup**: a macro set to run automatically every time Obsidian launches, with no interaction.
- **Adds commands**: choices that register a command in the palette / hotkeys.
- **Overwrites existing choices or files**, **sends content to an AI provider**, **triggers other Obsidian commands**, and similar.

Each row names the choice it comes from. Hover any badge for a plain-language
explanation of what it means.

### Read the files before you trust them {#read-the-files-before-you-trust-them}

Every bundled file appears under **Files** with its destination and size. Click
**View contents** to read a script or template exactly as it will be written.
Files that are run as code are marked **Executable** (regardless of their
declared type), and very long or minified scripts are flagged as not fully
reviewable.

Besides JavaScript files (`.js`, `.cjs`, `.mjs`), a note, canvas, or Base can
carry runnable code too. One that contains a JavaScript code fence is flagged
with a critical **can be run as code** capability row and counts toward the
acknowledgement gate below, because it executes when something uses it: a
user-script step runs a note's first `js` fence as its script, and
[inline `js quickadd` fences](/docs/InlineScripts/) run whenever the file is
used as a template, **including as an AI Assistant prompt template**, where the
fence runs on every AI call. Other files, such as a Base without code or an
image, can't run, so you don't have to open them.

### Acknowledge the code before importing {#acknowledgement-gate}

When a package can run code, the **Import package** button stays disabled until
you have opened **View contents** on each bundled executable file and **View
code** on each choice with JavaScript in its settings, then ticked the
acknowledgement. The text beside the button says what is left, and reviewed
files and choices are marked.

:::caution
If a referenced script is **not** bundled, QuickAdd warns that it will run from
whatever file already exists at that path after import.
:::

### Preview a package from the command line {#preview-from-the-command-line}

For scripting or CI, the `quickadd:package-preview` command returns the same
review as JSON, without opening the modal:

```bash
obsidian quickadd:package-preview path=path/to/package.quickadd.json
```

Add `decode=true` to inline the decoded contents of each bundled file.

`quickadd:package-import` installs a package the same way the modal does, with
the modal's default decisions: choices whose id already exists are overwritten,
other choices are added, and templates go to your QuickAdd template folder when
one is set. A package that runs code is refused until you pass
`acknowledge=true`, which stands in for the modal's review and acknowledgement.

```bash
obsidian quickadd:package-import path=path/to/package.quickadd.json acknowledge=true
```

Use `choices=import|overwrite|duplicate|skip` and `files=write|overwrite|skip`
to force one mode for every choice or bundled file. `choices=import` never
replaces a choice: if any of the package's choices is already in your vault,
the import is refused and nothing changes (QuickAdd 2.30.0 or later). Choose
`overwrite`, `duplicate`, or `skip` for those instead.

## Share your own workflow {#export-a-package}

1. Open **Settings → QuickAdd** and scroll to the choices list.
2. Click **Export package…** in the Packages setting.
3. Use the filter to find the choices you want to share, then tick their
   checkboxes. Any dependent choices or scripts are added automatically.
4. Review the summary panel to confirm how many choices and assets are included.
5. Choose **Copy JSON** (puts the package on your clipboard), or click **Save**
   in the **Save to file** row to write it to the path shown there. When saving,
   QuickAdd creates any missing folders inside your vault automatically.

![The Export QuickAdd package modal with the Reading folder, its two choices, and the Weekly review macro ticked. The package summary shows 2 selected choices, 4 total packaged, 2 auto-included, 1 script embedded, and 1 template embedded. Below it are the Save to file row with its Save button, then the Cancel and Copy JSON buttons](../Images/package-export-light.png)
![The Export QuickAdd package modal with the Reading folder, its two choices, and the Weekly review macro ticked. The package summary shows 2 selected choices, 4 total packaged, 2 auto-included, 1 script embedded, and 1 template embedded. Below it are the Save to file row with its Save button, then the Cancel and Copy JSON buttons](../Images/package-export-dark.png)

:::caution
If a referenced script is missing from your vault, the exporter finishes with a
warning so you can locate or recreate the file before you share the package.
:::

## Check version compatibility {#version-compatibility}

Packages record the QuickAdd version and a schema number, so future releases can
warn you when a file needs a newer plugin. If you see a schema version error,
upgrade QuickAdd in both vaults and export the package again.
