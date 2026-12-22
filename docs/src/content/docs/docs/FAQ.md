---
title: Sync QuickAdd between devices
description: How to sync your QuickAdd choices, macros, and scripts between devices, and why API keys stay local to each one
slug: docs/FAQ
---

<a id="syncing-quickadd-between-devices"></a>

QuickAdd keeps your choices, macros, global variables, and settings in one file: `<vault>/.obsidian/plugins/quickadd/data.json`. If your sync setup includes Obsidian's configuration folder, your whole QuickAdd setup follows you.

Two things don't travel with it:

- **The plugin itself.** QuickAdd must be installed and enabled on the other device. Obsidian tracks enabled plugins in `<vault>/.obsidian/community-plugins.json`.
- **Secrets.** API keys stored through Obsidian's secret storage stay on the device where you entered them, so enter them once per device.

## When changes show up

In QuickAdd 2.30.0 or later, a device that's already running picks up the synced `data.json` on its own, so your changes appear without a restart. Earlier versions read `data.json` only when QuickAdd loads: after the files have synced, restart Obsidian on the receiving device, or toggle QuickAdd off and on in **Settings → Community plugins**, and your changes appear.

## Obsidian Sync

Check **Settings → Sync** on each device:

- Enable **Active community plugin list** and **Installed community plugin list** under **Vault configuration sync** if you want Obsidian Sync to install and enable QuickAdd for you.
- If a macro runs a standalone `.js` user script, enable **Sync all other types**. Obsidian Sync skips `.js` files unless that setting is on (see [Sync settings](https://obsidian.md/help/sync/settings)). That is why a macro can arrive on the other device with its script missing: the configuration syncs, the script doesn't, and the macro fails.
- Scripts kept in Markdown notes sync like any other note and sidestep the file-type toggle entirely. See [User scripts](/docs/UserScripts/) for both script forms.

## iCloud, Dropbox, Git, and other tools

With iCloud, Dropbox, Git, Syncthing, or any other file-sync tool, the file-type toggle doesn't apply. Make sure the tool syncs the whole `.obsidian` folder plus your script files. Before QuickAdd 2.30.0, also restart or re-enable QuickAdd on the other device.

## Copy it over once

For a one-time transfer, [export a QuickAdd package](/docs/Choices/Packages/) and import it on the other device. A package moves your QuickAdd configuration and bundled dependent scripts. Secrets still stay local, so enter those on each device.
