---
title: Template property types
description: Write proper Obsidian property types from template frontmatter variables, and optionally convert text into typed properties
slug: docs/TemplatePropertyTypes
---

When a template or capture writes front matter, QuickAdd can store each value as
the right Obsidian property type: a List, a Number, or a Checkbox instead of
text that only looks like one.

## What gets converted {#overview}

| Value | Becomes a typed property | Setting |
| --- | --- | --- |
| A list or object from a script | Always | None |
| A number, checkbox value, or date you type for a plain `{{VALUE}}` | Always | None |
| Other text, such as `"a, b, c"` | When string conversion is on | [String conversion (beta)](#enabling-the-string-conversion-beta) |

**Lists and objects are always handled.** When a script provides an array or an
object, QuickAdd writes it as a real property through Obsidian's own YAML
serializer. That is how the
[Movie and series notes](/docs/Examples/Macro_MovieAndSeriesScript/) example
turns an array of links into a List of links.

**Only string conversion is in beta.** It looks at the text itself: a comma or
bullet-list string becomes a List, `"42"` becomes a Number, and `"true"` becomes
a Checkbox. It is off by default, because it changes a value's type based on
what the value looks like.

Here is what the string conversion does to a comma-separated author list:

**Before:**
```yaml
authors: "John Doe, Jane Smith, Bob Wilson"  # Manual string formatting
```

**After:**
```yaml
authors:
  - John Doe
  - Jane Smith  
  - Bob Wilson
```

:::tip[Prefer explicit format-syntax options]
When you want a specific input or type, [format syntax](/docs/FormatSyntax/)
gives you one directly, with no setting to turn on:

- [`{{VALUE:x|type:number}}` / `|type:slider` / `|type:checkbox` / `|type:text`](/docs/FormatSyntax/#value-property-types): pick the right input widget; `|type:slider|min:0|max:100` is useful for bounded Number properties, and `|type:text` keeps a number-looking value (e.g. `0042`) a string.
- [`{{VALUE:a,b,c|multi}}`](/docs/FormatSyntax/#value-multi): a multi-select picker that writes a real List (also `|multi:linklist` for link lists).
- [`{{VALUE:aliases|multi}}`](/docs/FormatSyntax/#value-text-list): a prompt for several values you type, also written as a real List.
- [`{{VDATE:when,fmt|time}}`](/docs/FormatSyntax/#vdate-time): a date **and time** picker for `Date & time` properties.
:::

In practice, string conversion mostly matters for turning comma or bullet text
into a List.

## Turn on string conversion (beta) {#enabling-the-string-conversion-beta}

To convert text values too:

1. Open **Settings → QuickAdd → Advanced** (QuickAdd 2.30.0 or later; earlier versions show it on the main QuickAdd tab).
2. Toggle **"Convert string front matter variables to typed properties (Beta)"**.

## Walkthrough {#basic-usage}

### 1. Set structured data in a script {#1-set-structured-data-in-scripts}

Use native JavaScript types instead of building strings:

```javascript
QuickAdd.variables.authors = ["John Doe", "Jane Smith", "Bob Wilson"];
QuickAdd.variables.tags = ["research", "ai", "papers"];
QuickAdd.variables.metadata = {
    rating: 5,
    conference: "ICML",
    keywords: ["ML", "AI"]
};
QuickAdd.variables.published = true;
QuickAdd.variables.year = 2023;
QuickAdd.variables.notes = null;
```

### 2. Use them in a template {#2-use-in-templates}

Your template syntax stays exactly the same:

```yaml
---
title: "{{VALUE:title}}"
authors: "{{VALUE:authors}}"
tags: "{{VALUE:tags}}"
metadata: "{{VALUE:metadata}}"
published: "{{VALUE:published}}"
year: "{{VALUE:year}}"
notes: "{{VALUE:notes}}"
---

# {{VALUE:title}}

Content here...
```

### 3. Read the result {#3-get-perfect-property-types}

With [string conversion](#enabling-the-string-conversion-beta) turned on, the
result is properly formatted as Obsidian property types:

```yaml
---
title: "My Research Paper"
authors:
  - John Doe
  - Jane Smith
  - Bob Wilson
tags:
  - research
  - ai
  - papers
metadata:
  rating: 5
  conference: ICML
  keywords:
    - ML
    - AI
published: true
year: 2023
notes:
---

# My Research Paper

Content here...
```

In Obsidian's Properties view, `authors` is a List, `tags` are tags,
`published` is a Checkbox, and `year` is a Number. `notes` is empty. Obsidian
has no property type for nested objects, so `metadata` shows as raw JSON:

![The Properties panel of the resulting My Research Paper note: title as text, authors as a list of three names, tags as research, ai, and papers, metadata as raw JSON, published as a ticked checkbox, year as the number 2023, and notes as Empty](./Images/template-property-types-result-light.png)
![The Properties panel of the resulting My Research Paper note: title as text, authors as a list of three names, tags as research, ai, and papers, metadata as raw JSON, published as a ticked checkbox, year as the number 2023, and notes as Empty](./Images/template-property-types-result-dark.png)

With string conversion off, the lists and the `metadata` object come out the same
way. Because this template wraps each placeholder in quotes, `published`,
`year`, and `notes` stay quoted strings (`"true"`, `"2023"`, `""`).

## Which JavaScript type becomes which property {#supported-data-types}

| JavaScript Type | Property Output | Example |
|-----------------|-------------|---------|
| **Array** | List property | `["a", "b"]` → `- a`<br />`- b` |
| **Empty Array** | Empty list | `[]` → `[]` |
| **Object** | Object property | `{key: "value"}` → `key: value` |
| **Empty Object** | Empty mapping | `{}` → `{}` |
| **Number** | Number literal | `42` → `42` |
| **Boolean** | Boolean literal | `true` → `true` |
| **Null** | Null literal | `null` → `null` |
| **String** | String (unchanged) | `"text"` → `text` |

### QuickAdd respects the type you set in Obsidian {#respecting-obsidian-property-types}

QuickAdd looks at the type you've assigned in Obsidian's *Properties* UI for
each field and formats the value accordingly:

- **`tags` / multi-select (`multitext`) / list**: strings such as `foo, bar` or bullet items become proper arrays.
- **Scalar types** (`text`, `number`, `date`, `datetime`, `checkbox`) stay as single values, even if the text contains commas or line breaks.
- **Unknown type**: only obvious arrays, such as YAML lists or JSON arrays, are split.

This means you can safely type natural prose like `Hello, world` into a
`description` prompt without QuickAdd turning it into a YAML list, while
`sources` marked as a multi-value property will still receive a properly
formatted array.

<a id="complex-nested-structures"></a>
<a id="project-management"></a>

Nesting goes as deep as you need: objects inside objects, arrays inside
objects, arrays **of** objects (a project's
`tasks: [{ name: "Research", complete: true }]` becomes a list of mappings),
and `null` leaves all serialize the same way. The worked example below shows a
nested structure end to end.

<a id="real-world-examples"></a>

## A worked example: academic papers {#academic-papers}

One structure from a script, through a template, into typed front matter.

**Script:**
```javascript
// From Zotero or other source
const paper = {
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
    year: 2017,
    venue: "NIPS",
    keywords: ["attention", "transformer", "neural networks"],
    metrics: {
        citations: 50000,
        pages: [3000, 3010]
    }
};

Object.assign(QuickAdd.variables, paper);
```

**Template:**
```yaml
---
title: "{{VALUE:title}}"
authors: "{{VALUE:authors}}"
year: "{{VALUE:year}}"
venue: "{{VALUE:venue}}"
keywords: "{{VALUE:keywords}}"
metrics: "{{VALUE:metrics}}"
---

# {{VALUE:title}}

## Summary
Paper by {{VALUE:authors}} published in {{VALUE:venue}} ({{VALUE:year}}).
```

**Output:**
```yaml
---
title: Attention Is All You Need
authors:
  - Ashish Vaswani
  - Noam Shazeer
  - Niki Parmar
year: 2017
venue: NIPS
keywords:
  - attention
  - transformer
  - neural networks
metrics:
  citations: 50000
  pages:
    - 3000
    - 3010
---

# Attention Is All You Need

## Summary
Paper by Ashish Vaswani,Noam Shazeer,Niki Parmar published in NIPS (2017).
```

## Captures and fresh templates {#captures--fresh-templates}

When a capture choice creates a new file, QuickAdd analyses the just-generated
front matter instead of relying on cached metadata. The capture payload is
inserted **after** the closing `---`, so YAML stays at the top of the note even
on the first run.

For list-style placeholders inside the front matter, QuickAdd resolves the
parent property and respects the type you set in Obsidian:

```yaml
---
sources:
  - "{{VALUE:sources}}"
description: "{{VALUE:description}}"
---
```

| Property type (in Obsidian) | Behaviour |
| --------------------------- | --------- |
| `multitext`, `tags`, `list` | `sources` becomes a YAML array (`- value`) using your prompt input. |
| `text`, `number`, `checkbox`, `date`, `datetime` | Values remain scalars; commas or line breaks no longer force list formatting. |

Example output:

```yaml
sources:
  - [[Episode 1]]
  - [[Episode 2]]
description: This stays a single string, even with commas.
```

## Feedback and support {#feedback--support}

Try string conversion on your own templates before you rely on it. If it guesses
a type wrong, [open an issue](https://github.com/chhoumann/quickadd/issues) with
the template and the value that triggered it.
