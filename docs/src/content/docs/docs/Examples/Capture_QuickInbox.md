---
title: Catch a thought in your inbox
description: Add a timestamped line to one inbox note with a hotkey, without leaving the note you are working in
slug: docs/Examples/Capture_QuickInbox
package: inbox-capture
level: 1
---

Press a hotkey, type a line, press Enter. QuickAdd adds it to the end of
`Inbox.md` with the date and time, and your cursor stays where it was.

![QuickAdd's Quick capture prompt open over a project note, with Inbox.md as the target and the entry "Ask the framer about non-reflective glass"](../Images/examples/inbox-capture-prompt-light.png)
![QuickAdd's Quick capture prompt open over a project note, with Inbox.md as the target and the entry "Ask the framer about non-reflective glass"](../Images/examples/inbox-capture-prompt-dark.png)

This is a good first workflow: one choice, no template, no script.

## Build it yourself

Imported the package above? It is ready to use. Skip to
[Give it a hotkey](#give-it-a-hotkey).

1. In **Settings → QuickAdd**, click **New choice** → **Capture** and set
   **Name** to `Quick capture`.
2. Set **Capture to** to `Inbox.md` and turn on **Create file if it doesn't
   exist**.
3. Set **Write position** to **Bottom of file**.
4. In **Capture format**, enter:

   ```text
   - {{DATE:YYYY-MM-DD HH:mm}} {{VALUE}}
   ```

5. Set **Use editor selection as default value** to **Ignore selection**, so
   text you have selected doesn't stand in for your entry.
6. Turn on **Add to command palette**.

## Give it a hotkey

Open **Settings → Hotkeys**, search for `Quick capture`, click **+**, and press
the keys you want.

## What you get

Each run adds one line:

```markdown
- 2026-11-10 13:27 Ask Lena which printer she used for her zine
- 2026-11-11 14:32 Ask the framer about non-reflective glass
```

![Inbox.md in Obsidian with four timestamped lines](../Images/examples/inbox-capture-result-light.png)
![Inbox.md in Obsidian with four timestamped lines](../Images/examples/inbox-capture-result-dark.png)

## Make it yours

- **Use today's daily note instead.** Set **Capture to** to `{{DAILY}}`. See
  [Add entries to your daily note](/docs/Examples/Capture_ToDailyNote/).
- **Save tasks.** Turn on **Task**, and each line starts with a checkbox.
- **Type several in a row.** [Brain dump](/docs/Examples/Macro_BrainDump/) keeps
  asking until you press Esc.
