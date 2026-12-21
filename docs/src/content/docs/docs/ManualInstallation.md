---
title: Manual installation
description: Install QuickAdd manually from GitHub release files into your vault's plugins folder when the plugin browser is unavailable
slug: docs/ManualInstallation
---

Use this when you can't install QuickAdd from Obsidian's Community plugins
browser. QuickAdd needs Obsidian 1.13.0 or later.

1. Open the [latest release](https://github.com/chhoumann/quickadd/releases/latest) on GitHub.
2. Under **Assets**, download `main.js`, `manifest.json`, and `styles.css`.
3. Open your vault's plugins folder. In Obsidian, go to **Settings → Community plugins** and click the folder icon next to **Installed plugins**.
4. Create a folder named `quickadd` inside it, or open the existing one if QuickAdd is already installed.
5. Copy the three files into `.obsidian/plugins/quickadd/`.
6. Restart Obsidian. In **Settings → Community plugins**, turn off **Restricted mode** if it is on, and enable **QuickAdd** under **Installed plugins**.

When you're done, the folder holds these files:

```text
.obsidian/plugins/quickadd/main.js
.obsidian/plugins/quickadd/manifest.json
.obsidian/plugins/quickadd/styles.css
```

The files must be inside the `quickadd` folder. Obsidian doesn't load plugin
files placed directly in `.obsidian/plugins/`.

To update, replace the same three files. Keep `data.json` and anything else in
the `quickadd` folder, because that is where your choices and settings live.
