---
title: FAQ
description: Short answers about hotkeys, Templater, daily notes, phones, and syncing QuickAdd between devices
slug: docs/FAQ
---

## How do I run a choice with a hotkey?

In **Settings → QuickAdd**, click the lightning icon on the choice's row to add
it to the command palette. Then open **Settings → Hotkeys**, search for the
choice, and press your keys. On a phone, tap **⋮** → **Enable in command
palette**.

## Do I need Templater?

No. QuickAdd fills in dates, prompts, and links with its own
[format syntax](/docs/FormatSyntax/). If you already use Templater, its tags in
your templates still run. [Coming from Templater](/docs/ComingFromTemplater/)
shows the QuickAdd way to do each job.

## How do I capture to today's daily note?

Set **Capture to** to `{{DAILY}}`. It follows the folder and date format in your
**Daily notes** settings. See
[Add entries to your daily note](/docs/Examples/Capture_ToDailyNote/).

## Does QuickAdd work on phones?

Yes. Your choices and templates run in Obsidian's mobile app, and so do most
scripts. The [CLI](/docs/Advanced/CLI/) needs a computer. Obsidian can't open `.js` files on
a phone, so keep a script you want to edit there
[in a note](/docs/UserScripts/#scripts-in-a-note-code-block).

## How do I sync QuickAdd between devices? {#syncing-quickadd-between-devices}

QuickAdd keeps your choices, macros, global variables, and settings in one file: `<vault>/.obsidian/plugins/quickadd/data.json`. If your sync setup includes Obsidian's configuration folder, your whole QuickAdd setup follows you.

Two things don't travel with it:

- **The plugin itself.** QuickAdd must be installed and enabled on the other device. Obsidian tracks enabled plugins in `<vault>/.obsidian/community-plugins.json`.
- **Secrets.** API keys stored through Obsidian's secret storage stay on the device where you entered them, so enter them once per device.

### When changes show up

In QuickAdd 2.30.0 or later, a device that's already running picks up the synced `data.json` on its own, so your changes appear without a restart. Earlier versions read `data.json` only when QuickAdd loads: after the files have synced, restart Obsidian on the receiving device, or toggle QuickAdd off and on in **Settings → Community plugins**, and your changes appear.

### Obsidian Sync

Check **Settings → Sync** on each device:

- Enable **Active community plugin list** and **Installed community plugin list** under **Vault configuration sync** if you want Obsidian Sync to install and enable QuickAdd for you.
- If a macro runs a standalone `.js` user script, enable **Sync all other types**. Obsidian Sync skips `.js` files unless that setting is on (see [Sync settings](https://obsidian.md/help/sync/settings)). That is why a macro can arrive on the other device with its script missing: the configuration syncs, the script doesn't, and the macro fails.
- Scripts kept in Markdown notes sync like any other note and sidestep the file-type toggle entirely. See [User scripts](/docs/UserScripts/) for both script forms.

### iCloud, Dropbox, Git, and other tools

With iCloud, Dropbox, Git, Syncthing, or any other file-sync tool, the file-type toggle doesn't apply. Make sure the tool syncs the whole `.obsidian` folder plus your script files. Before QuickAdd 2.30.0, also restart or re-enable QuickAdd on the other device.

### Copy it over once

For a one-time transfer, [export a QuickAdd package](/docs/Choices/Packages/) and import it on the other device. A package moves your QuickAdd configuration and bundled dependent scripts. Secrets still stay local, so enter those on each device.
