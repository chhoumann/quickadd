---
title: Look up a book
description: Search Open Library from Obsidian, pick the right book, and get a note with its author, year, page count, and cover. No API key needed.
slug: docs/Examples/Macro_BookFinder
package: book-finder
level: 3
---

Type part of a title and pick the right book. The macro creates a note with the
author, year, page count, and cover filled in.

![A list of books matching piranesi in Obsidian, each with its cover, author, and year](../Images/examples/book-finder-pick-light.png)
![A list of books matching piranesi in Obsidian, each with its cover, author, and year](../Images/examples/book-finder-pick-dark.png)

Book data comes from [Open Library](https://openlibrary.org/), a free service
from the Internet Archive. You don't need an account or an API key.

## Usage

1. Run **Add book note** from the command palette.
2. Type a title, an author, or an ISBN. A short clipboard text is filled in for
   you.
3. Pick the book. Its note opens in `Books/`, with the cursor under **Notes**.

![The finished Piranesi note with authors, published, pages, and status properties, the cover, and an empty bullet under Notes](../Images/examples/book-finder-note-light.png)
![The finished Piranesi note with authors, published, pages, and status properties, the cover, and an empty bullet under Notes](../Images/examples/book-finder-note-dark.png)

## Installation

Imported the package above? The script, the template, and the **Add book note**
macro are already in place.

To build it by hand:

1. <a href="/scripts/BookFinder.js" download>Download BookFinder.js</a> and save
   it in your vault, for example in `scripts/`. QuickAdd doesn't list scripts in
   `.obsidian` or in other folders whose names start with a dot.
2. Save the [template](#example-template) below as `Templates/Book.md`.
3. In **Settings → QuickAdd**, click **New choice** → **Macro** and name it
   `Add book note`. Turn on **Show in command palette** for it.
4. In the **User scripts** box, type `BookFinder`, pick the script, and click
   **Add**.
5. Click **Template** in the command bar to add a Template step. Open its cog:
   - Set **Template path** to `Templates/Book.md`.
   - Set **File name** to `{{VALUE:fileName}}` (before QuickAdd 2.30.0, this is
     **File name format**; turn its toggle on first).
   - Set **New note location** to **In a specific folder** and add `Books`.
   - Turn **Open** on.

### Example template

```markdown title="Templates/Book.md"
---
authors: {{VALUE:authors}}
published: {{VALUE:year}}
pages: {{VALUE:pages}}
status: To read
---
# {{VALUE:title}}

![cover|85]({{VALUE:Poster}})

## Notes
- {{CURSOR}}

## About
{{VALUE:description}}
```

## What you can put in the template {#fields}

| Placeholder | What it holds |
| --- | --- |
| `{{VALUE:title}}` | The title |
| `{{VALUE:authors}}` | A list of authors, written as a List property |
| `{{VALUE:year}}` | The year it was first published |
| `{{VALUE:pages}}` | The usual page count across editions |
| `{{VALUE:categories}}` | Up to five subjects |
| `{{VALUE:description}}` | The description, when Open Library has one |
| `{{VALUE:Poster}}` | The address of the cover image |
| `{{VALUE:fileName}}` | The title without characters a file name can't have |

Open Library has gaps, so a field can be empty.
