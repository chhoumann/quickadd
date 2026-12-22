---
title: Start Toggl timers
description: Start preset Toggl Track time entries from a customizable menu using a macro and the Obsidian Toggl integration plugin
slug: docs/Examples/Macro_TogglManager
package: toggl-manager
level: 4
---

This [Macro](/docs/Choices/MacroChoice/) allows you to set preset time entries for [Toggl Track](https://track.toggl.com).

It uses the [Toggl plugin](https://github.com/mcndt/obsidian-toggl-integration) for [Obsidian](https://obsidian.md). Make sure that is set up before you continue.

![Toggl Manager](../Images/TogglManager.gif)

We'll need to install a QuickAdd user script for this to work. I made a [video that shows how](https://www.youtube.com/watch?v=gYK3VDQsZJo&t=1730s).
You will need to add the user script to a new Macro choice, which you then run from the QuickAdd menu.
You can find the script <a href="/scripts/togglManager.js" download>here</a>.

## Installation
Imported the package above? The script and the **Toggl manager** macro are already in place. Connect the Toggl plugin as described under **After importing** in the card if you have not yet, then skip to [Configuration](#configuration) to set up your own menu.

1. Save the script (`togglManager.js`) to your vault. Make sure it is saved as a JavaScript file, meaning that it has the `.js` at the end. **Important:** Do not save scripts in the `.obsidian` directory, because QuickAdd ignores them there. Valid locations include folders like `/scripts/`, `/macros/`, or any custom folder in your vault.
2. In **Settings → QuickAdd**, click **New choice** → **Macro**. The Macro Builder opens; click its name at the top to rename it. I named mine ``⏳ Toggl Manager``.
3. Add the user script to the command list.

Your Macro should look like this:

![The Toggl Manager macro, with the togglManager user script as its only command](../Images/TogglManagerMacro-light.png)
![The Toggl Manager macro, with the togglManager user script as its only command](../Images/TogglManagerMacro-dark.png)

## Configuration
You will need to configure your script to match your own settings. I have included some example settings from my own setup, but you'll likely want to make it match your own preferences.

To customize the script, open the JavaScript file you just saved. You'll see this menu setup:
````js
const menu = {
    "🧠 Learning & Skill Development": { // Sub-menu for Learning and Skill Development
        togglProjectName: "Learning & Skill Development", // Name of your corresponding Toggl project
        menuOptions: {
            "✍ Note Making": "Note Making", // Preset time entry. The left part is what's displayed, and the right part is what Toggl gets.
            "🃏 Spaced Repetition": "Spaced Repetition", // So for this one, I would see '🃏 Spaced Repetition' in my menu, but Toggl would receive 'Spaced Repetition' as the entry.
            "📖 Read Later Processing": "Read Later Processing",
            "👨‍💻 Computer Science & Software Engineering": "Computer Science & Software Engineering",
        }
    },
    "🤴 Personal": {
        togglProjectName: "Personal",
        menuOptions: {
            "🏋️‍♂️ Exercise": "Exercise",
            "🧹 Chores": "Chores",
            "👨‍🔬 Systems Work": "Systems Work",
            "🌀 Weekly Review": "Weekly Review",
            "📆 Monthly Review": "Monthly Review",
            "✔ Planning": "Planning",
        }
    },
    "👨‍🎓 School": {
        togglProjectName: "School",
        menuOptions: {
            "🧠 Machine Intelligence (MI)": "Machine Intelligence (MI)",
            "💾 Database Systems (DBS)": "Database Systems (DBS)",
            "🏃‍♂ Agile Software Engineering (ASE)": "Agile Software Engineering (ASE)",
            "💻 P5": "P5",
        }
    }
};
````

In the menu, there'll be 3 sub-menus with their own time entries. I have added some comments to explain the anatomy of the menu.

You can customize it however you like. You can add more menus, remove menus, and so on.
