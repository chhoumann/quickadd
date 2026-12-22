---
title: Shut down the day
description: Close today's daily note, move open tasks to tomorrow, and log the day in a table with one macro that chains a script, a form, a condition, and three captures
slug: docs/Examples/Macro_DailyShutdown
package: daily-shutdown
level: 4
---

Run this at the end of the day. It counts the tasks in today's daily note, asks
you three things in one form, and then updates three notes:

- **Today** gets a short summary, and the tasks you moved are marked.
- **Tomorrow** gets those tasks under `## Tasks`.
- **Shutdown log** gets a new row with the numbers.

![A form titled Shut down the day, 3 done, 2 still open. It asks for the best part of today, energy on a slider from 1 to 5, and which open tasks move to tomorrow](../Images/examples/shutdown-form-light.png)
![A form titled Shut down the day, 3 done, 2 still open. It asks for the best part of today, energy on a slider from 1 to 5, and which open tasks move to tomorrow](../Images/examples/shutdown-form-dark.png)

## Run it

1. Open today's daily note. Any `- [ ]` and `- [x]` lines count, wherever they
   are in the note.
2. Run **Shut down the day** from the command palette.
3. Fill in the form. Every open task is picked to move; click the **×** on one
   to leave it where it is.

Today's note now ends like this:

![The daily note with a new Shutdown section: Finished 3, moved 2 to tomorrow, Energy 4 out of 5, and the best part of the day. The two moved tasks above are plain bullets ending in moved to tomorrow](../Images/examples/shutdown-today-light.png)
![The daily note with a new Shutdown section: Finished 3, moved 2 to tomorrow, Energy 4 out of 5, and the best part of the day. The two moved tasks above are plain bullets ending in moved to tomorrow](../Images/examples/shutdown-today-dark.png)

Moved tasks become plain bullets in today's note, so they aren't open in two
places, and running the macro again doesn't move them twice.

## How it works

Open **Shut down the day** in **Settings → QuickAdd** to see its steps:

| Step | Type | What it does |
| --- | --- | --- |
| dailyShutdown | User script | Reads today's note, shows the form, and sets `done`, `moved`, `energy`, `highlight`, and `tasks` |
| If tasks are moving | Conditional | Runs the next step only when `moved` is greater than 0 |
| Move tasks to tomorrow | Macro | Writes `{{VALUE:tasks}}` under `## Tasks` in tomorrow's note, then marks those tasks in today's |
| Close today's note | Capture | Writes the summary under `## Shutdown` in `{{DAILY}}` |
| Add a row to the log | Capture | Adds a table row at the end of `Shutdown log.md` |

If the tasks can't be added to tomorrow's note, the macro stops there. Today's
note stays as it was, so you can fix the problem and run it again.

Four ideas here are worth reusing:

- **A script hands values to the steps after it.** It sets
  `variables.done = 3`, and the captures read it back as `{{VALUE:done}}`. See
  [Variables and data flow](/docs/VariablesDataFlow/).
- **One form instead of several prompts.** The script calls
  [`requestInputs`](/docs/QuickAddAPI/#requestinputs) with a text field, a
  slider, and a pick list.
- **The same path, a different day.** Both daily note captures use
  [`{{DAILY}}`](/docs/FormatSyntax/#daily). **Move tasks to tomorrow** has
  [Which day](/docs/Choices/TemplateChoice/#date-origin) set to one day forward,
  so its capture writes to tomorrow's note and creates it if needed.
- **Check before you change.** A capture that fails shows an error, but the macro
  goes on to the next step. So **Move tasks to tomorrow** ends with a second
  function from the same script, `dailyShutdown::markMoved`, which marks today's
  tasks only once they are in tomorrow's note.

## Make it yours

- **Change the summary.** Open the **Close today's note** step and edit its
  **Capture format**.
- **Use other headings.** Each capture's **Insert after** field holds its
  heading. A missing heading is added at the end of the note.
- **Track something else.** Add a field to the form in the
  <a href="/scripts/dailyShutdown.js" download>script</a>, then use its `id` in
  a format, such as `{{VALUE:steps}}`. Add a matching column to
  `Templates/Shutdown log.md` before the log is first created.
