import { TFile } from "obsidian";
import { describe, it, expect } from "vitest";
import { RequirementCollector } from "./RequirementCollector";
import { getUnresolvedRequirements } from "./collectChoiceRequirements";
import { buildValueVariableKey } from "src/utils/valueSyntax";

// Light stubs for app/plugin
const makeApp = () => ({
  workspace: { getActiveFile: () => null },
  vault: { getAbstractFileByPath: () => null, cachedRead: async () => "" },
} as any);
const makePlugin = (overrides: Record<string, unknown> = {}) =>
  ({
    settings: {
      inputPrompt: "single-line",
      globalVariables: {},
      ...overrides,
    },
  } as any);

const createCollector = () => new RequirementCollector(makeApp(), makePlugin());

describe("RequirementCollector", () => {
  it("collects VALUE with default and options", async () => {
    const rc = createCollector();
    await rc.collect("{{VALUE:title|Untitled}} and {{VALUE:low,medium,high}}" );

    const reqs = Array.from(rc.requirements.values());
    const byId = Object.fromEntries(reqs.map(r => [r.id, r]));

    expect(byId["title"].defaultValue).toBe("Untitled");
    expect(byId["low,medium,high"].type).toBe("dropdown");
  });

  // Property captures may use {{PROPERTY}}, which the run fills in without asking.
  it("scans past {{PROPERTY}} without asking for it", async () => {
    const rc = createCollector();
    await rc.collect("{{PROPERTY}}, {{VALUE:x}}");

    expect([...rc.requirements.keys()]).toEqual(["x"]);
  });

  it("collects VALUE labels for single and multi inputs", async () => {
    const rc = createCollector();
    const multiToken = "low,medium,high|label:Priority";
    await rc.collect(
      `{{VALUE:title|label:Snake cased name}} and {{VALUE:${multiToken}}} {{VALUE:done|type:checkbox|label:Completed?}}`,
    );

    const reqs = Array.from(rc.requirements.values());
    const byId = Object.fromEntries(reqs.map((r) => [r.id, r]));

    expect(byId["title"].label).toBe("Snake cased name");
    expect(byId["title"].description).toBeUndefined();
    // The run titles a checkbox picker with its label too.
    expect(byId["done"]).toMatchObject({ label: "Completed?", type: "dropdown" });
    const variableKey = buildValueVariableKey(
      "low,medium,high",
      "Priority",
      true,
    );
    expect(byId[variableKey].label).toBe("Priority");
    expect(byId[variableKey].type).toBe("dropdown");
  });

  describe("option-list labels", () => {
    const labelOf = async (format: string, id: string) => {
      const rc = createCollector();
      await rc.collect(format);
      return rc.requirements.get(id)?.label;
    };

    it("labels an anonymous list by its options, keeping the spec as id", async () => {
      expect(await labelOf("{{VALUE:happy,sad}}", "happy,sad")).toBe("happy / sad");
      expect(
        await labelOf("{{VALUE:alpha,beta,gamma|multi}}", "alpha,beta,gamma"),
      ).toBe("alpha / beta / gamma");
    });

    it("labels a list by its |text: entries when it has them", async () => {
      expect(
        await labelOf("{{VALUE:lo,hi|text:Low,High}}", "lo,hi"),
      ).toBe("Low / High");
    });

    it("cuts a long list at a whole option", async () => {
      expect(
        await labelOf(
          "{{VALUE:Monday,Tuesday,Wednesday,Thursday,Friday}}",
          "Monday,Tuesday,Wednesday,Thursday,Friday",
        ),
      ).toBe("Monday / Tuesday / Wednesday…");
    });

    it("labels a named list by its |name:", async () => {
      expect(await labelOf("{{VALUE:work,home|name:category}}", "category")).toBe(
        "category",
      );
    });

    it("prefers |label: over |name:", async () => {
      expect(
        await labelOf("{{VALUE:work,home|name:category|label:Area}}", "category"),
      ).toBe("Area");
    });
  });

  describe("field order (#1876)", () => {
    it("lists fields in the order the format reads, not by token type", async () => {
      const rc = createCollector();
      await rc.collect(
        "### {{VALUE}}\n- {{FIELD:client}} {{VDATE:due,YYYY-MM-DD}} {{VALUE:qty}} {{MVALUE}} {{VALUE:due}}",
      );

      expect([...rc.requirements.keys()]).toEqual([
        "value", "FIELD:client", "due", "qty", "mvalue",
      ]);
    });

    it("places a reused date where the date is first used", async () => {
      const rc = createCollector();
      await rc.collect("{{VALUE:due}} {{VALUE:qty}} {{VDATE:due,YYYY-MM-DD}}");

      expect([...rc.requirements.values()].map(({ id, type }) => [id, type])).toEqual([
        ["due", "date"], ["qty", "text"],
      ]);
    });

    it("keeps fields from an earlier string, like the file name, first", async () => {
      const rc = createCollector();
      await rc.collect("{{VALUE:title}}", "noteTitle");
      await rc.collect("{{VALUE}} {{VDATE:due,YYYY-MM-DD}} {{VALUE:title}}");

      expect([...rc.requirements.keys()]).toEqual(["title", "value", "due"]);
    });
  });

  it("collects VALUE text mappings for option lists", async () => {
    const rc = createCollector();
    await rc.collect("{{VALUE:🔼,⏫|text:Normal,High}}");

    const requirement = rc.requirements.get("🔼,⏫");
    expect(requirement?.options).toEqual(["🔼", "⏫"]);
    expect(requirement?.displayOptions).toEqual(["Normal", "High"]);
  });

  it("throws when VALUE text mappings have mismatched lengths", async () => {
    const rc = createCollector();

    await expect(
      rc.collect("{{VALUE:a,b|text:Only One}}"),
    ).rejects.toThrow(/same number of text entries and item entries/i);
  });

  it("does not treat case option as a legacy default for named VALUE", async () => {
    const rc = createCollector();
    await rc.collect("{{VALUE:title|case:kebab}}");

    const requirement = rc.requirements.get("title");
    expect(requirement?.defaultValue).toBeUndefined();
  });

  it("does not treat case option as a legacy default for unnamed VALUE", async () => {
    const rc = createCollector();
    await rc.collect("{{VALUE|case:kebab|label:Notes}}");

    const requirement = rc.requirements.get("value");
    // The unnamed VALUE's label is its name, not helper text under "Enter value" (#1876).
    expect(requirement?.label).toBe("Notes");
    expect(requirement?.description).toBeUndefined();
    expect(requirement?.defaultValue).toBeUndefined();
  });

  it("names a VDATE field after its |label: and keeps the name as its id (#1869)", async () => {
    const rc = createCollector();
    await rc.collect("{{VDATE:due,YYYY-MM-DD|label:Due|tomorrow}} {{VALUE:due}}");

    expect([...rc.requirements.values()]).toEqual([
      expect.objectContaining({ id: "due", label: "Due", type: "date", defaultValue: "tomorrow" }),
    ]);
  });

  it("gives a file-name {{VALUE:due}} the label of the VDATE that makes it a date", async () => {
    const rc = createCollector();
    await rc.collect("{{VALUE:due}}", "noteTitle");
    await rc.collect("{{VDATE:due,YYYY-MM-DD|label:Due}}");

    expect(rc.requirements.get("due")).toMatchObject({ label: "Due", type: "date" });
  });

  it("collects VDATE with format and default", async () => {
    const rc = createCollector();
    await rc.collect("{{VDATE:due, YYYY-MM-DD|tomorrow}}" );

    const [due] = Array.from(rc.requirements.values()).filter(r => r.id === "due");
    expect(due.type).toBe("date");
    expect(due.dateFormat).toBe("YYYY-MM-DD");
    expect(due.defaultValue).toBe("tomorrow");
  });

  it("collects frontmatter VDATE and neighboring VALUE dropdowns", async () => {
    const rc = createCollector();
    await rc.collect(`---
Date: {{VDATE:Due Date, YYYY-MM-DD}}
Priority: {{VALUE:Low,Medium,High|label:Priority}}
Status: {{VALUE:Todo,Doing,Done|label:Status}}
---
Body`);

    const due = rc.requirements.get("Due Date");
    expect(due).toMatchObject({
      id: "Due Date",
      label: "Due Date",
      type: "date",
      dateFormat: "YYYY-MM-DD",
    });
    expect(
      Array.from(rc.requirements.values()).find(
        (requirement) => requirement.label === "Priority",
      ),
    ).toMatchObject({
      type: "dropdown",
      options: ["Low", "Medium", "High"],
    });
    expect(
      Array.from(rc.requirements.values()).find(
        (requirement) => requirement.label === "Status",
      ),
    ).toMatchObject({
      type: "dropdown",
      options: ["Todo", "Doing", "Done"],
    });
  });

  it("collects no-format VDATE with the default date format", async () => {
    const rc = createCollector();
    await rc.collect("Date: {{VDATE:Due Date}}");

    expect(rc.requirements.get("Due Date")).toMatchObject({
      id: "Due Date",
      label: "Due Date",
      type: "date",
      dateFormat: "YYYY-MM-DD",
    });
  });

  it("collects lowercase and whitespace-tolerant VDATE syntax", async () => {
    const rc = createCollector();
    await rc.collect("{{vdate: due date , YYYY-MM-DD | tomorrow }}");

    expect(rc.requirements.get("due date")).toMatchObject({
      type: "date",
      dateFormat: "YYYY-MM-DD",
      defaultValue: "tomorrow",
    });
  });

  it("uses textarea for VALUE tokens with type:multiline", async () => {
    const app = makeApp();
    const plugin = makePlugin({ inputPrompt: "single-line" });
    const rc = new RequirementCollector(app, plugin);
    await rc.collect("{{VALUE:Body|type:multiline}}" );

    const requirement = rc.requirements.get("Body");
    expect(requirement?.type).toBe("textarea");
  });

  it("uses textarea for unnamed VALUE with type:multiline", async () => {
    const app = makeApp();
    const plugin = makePlugin({ inputPrompt: "single-line" });
    const rc = new RequirementCollector(app, plugin);
    await rc.collect("{{VALUE|type:multiline|label:Notes}}" );

    const requirement = rc.requirements.get("value");
    expect(requirement?.type).toBe("textarea");
    expect(requirement?.label).toBe("Notes");
  });

  it("respects global multiline setting for named VALUE tokens", async () => {
    const app = makeApp();
    const plugin = makePlugin({ inputPrompt: "multi-line" });
    const rc = new RequirementCollector(app, plugin);
    await rc.collect("{{VALUE:title}}" );

    const requirement = rc.requirements.get("title");
    expect(requirement?.type).toBe("textarea");
  });

  // Regression: issue #1184 — FIELD requirements were registered under the
  // bare field name ("People") while the runtime formatter looks up the
  // prefixed key ("FIELD:People"), so one-page values were lost and the
  // user was prompted a second time.
  describe("FIELD requirements (issue #1184)", () => {
    it("registers FIELD requirements under the runtime FIELD: key", async () => {
      const app = makeApp();
      const plugin = makePlugin();
      const rc = new RequirementCollector(app, plugin);
      await rc.collect("People: {{FIELD:People}}");

      expect(rc.requirements.get("FIELD:People")).toMatchObject({
        id: "FIELD:People",
        label: "People",
        type: "field-suggest",
      });
      expect(rc.requirements.has("People")).toBe(false);
    });

    it("keeps filters in the FIELD requirement id so runtime lookup matches", async () => {
      const app = makeApp();
      const plugin = makePlugin();
      const rc = new RequirementCollector(app, plugin);
      await rc.collect("{{FIELD:People|folder:Contacts}}");

      expect(rc.requirements.get("FIELD:People|folder:Contacts")).toMatchObject({
        id: "FIELD:People|folder:Contacts",
        type: "field-suggest",
      });
    });

    it("lists a named FIELD under its run variable, as one picker with a same-name VALUE (#2289)", async () => {
      const rc = new RequirementCollector(makeApp(), makePlugin());
      await rc.collect("# {{VALUE:client}}\n{{FIELD:project|folder:Work|name:client}} {{FIELD:project}}");

      expect([...rc.requirements.keys()]).toEqual(["client", "FIELD:project"]);
      expect(rc.requirements.get("client")).toMatchObject({
        type: "field-suggest",
        label: "project",
        fieldSpecifier: "project|folder:Work|name:client",
      });
      // A value passed up front, as the CLI's value-client=..., answers only the named FIELD.
      expect(
        getUnresolvedRequirements([...rc.requirements.values()], new Map([["Client", "Acme"]]))
          .map((requirement) => requirement.id),
      ).toEqual(["FIELD:project"]);
    });

    it("names the one-page field after its |label: (issue #1797)", async () => {
      const rc = new RequirementCollector(makeApp(), makePlugin());
      await rc.collect(
        "{{FIELD:person|label:Host}} {{FIELD:person|label:Note taker}}",
      );

      expect(rc.requirements.get("FIELD:person|label:Host")?.label).toBe("Host");
      expect(rc.requirements.get("FIELD:person|label:Note taker")?.label).toBe(
        "Note taker",
      );
    });

    it("lists a |link FIELD as a note picker, and leaves one with |multi to its own prompt", async () => {
      const rc = new RequirementCollector(makeApp(), makePlugin());
      await rc.collect("{{FIELD:author|link|default:Ann}} {{FIELD:author|text|default:Ann}} {{FIELD:author|multi|link}}");

      const fields = [...rc.requirements.values()];
      expect(fields.map(({ picksLink, runtimeOnly, defaultValue }) => [Boolean(picksLink), Boolean(runtimeOnly), defaultValue])).toEqual([
        [true, false, "Ann"],
        [false, false, undefined],
        [false, true, undefined],
      ]);
    });

    it("marks FIELD multi-select requirements as runtime-only", async () => {
      const app = makeApp();
      const plugin = makePlugin();
      const rc = new RequirementCollector(app, plugin);
      await rc.collect("{{FIELD:People|multi|folder:Contacts}}");

      expect(rc.requirements.get("FIELD:People|multi|folder:Contacts")).toMatchObject({
        id: "FIELD:People|multi|folder:Contacts",
        label: "People",
        type: "field-suggest",
        runtimeOnly: true,
      });
    });
  });

  // Issue #1429: a single-select |default-from:active FIELD prefills the one-page
  // form with the active note's current property value via req.defaultValue.
  describe("FIELD default-from:active (issue #1429)", () => {
    const mdFile = { extension: "md", path: "Active.md" } as any;
    const appWithActive = (frontmatter: Record<string, unknown>) =>
      ({
        workspace: { getActiveFile: () => mdFile },
        vault: { getAbstractFileByPath: () => null, cachedRead: async () => "" },
        metadataCache: {
          getFileCache: (f: any) =>
            f === mdFile ? { frontmatter } : null,
        },
      } as any);
    const executorWithActive = () => ({
      variables: new Map<string, unknown>(),
      triggerContext: { activeFile: mdFile },
    });

    it("prefills req.defaultValue from the active note's scalar property", async () => {
      const rc = new RequirementCollector(
        appWithActive({ project: "The Great Endeavor" }),
        makePlugin(),
        executorWithActive() as any,
      );
      await rc.collect("project: {{FIELD:project|default-from:active}}");

      expect(
        rc.requirements.get("FIELD:project|default-from:active"),
      ).toMatchObject({
        type: "field-suggest",
        defaultValue: "The Great Endeavor",
      });
    });

    it("leaves defaultValue undefined when the active note lacks the property", async () => {
      const rc = new RequirementCollector(
        appWithActive({ other: "x" }),
        makePlugin(),
        executorWithActive() as any,
      );
      await rc.collect("{{FIELD:project|default-from:active}}");

      const req = rc.requirements.get("FIELD:project|default-from:active");
      expect(req?.type).toBe("field-suggest");
      expect(req?.defaultValue).toBeUndefined();
    });

    it("does not prefill (and stays runtime-only) for a multi FIELD", async () => {
      const rc = new RequirementCollector(
        appWithActive({ topics: ["Alpha", "Beta"] }),
        makePlugin(),
        executorWithActive() as any,
      );
      await rc.collect("{{FIELD:topics|multi|default-from:active}}");

      const req = rc.requirements.get("FIELD:topics|multi|default-from:active");
      expect(req?.runtimeOnly).toBe(true);
      expect(req?.defaultValue).toBeUndefined();
    });

    it("leaves defaultValue undefined when no executor/trigger context is present", async () => {
      const rc = new RequirementCollector(
        appWithActive({ project: "Endeavor" }),
        makePlugin(),
      );
      await rc.collect("{{FIELD:project|default-from:active}}");

      const req = rc.requirements.get("FIELD:project|default-from:active");
      expect(req?.defaultValue).toBeUndefined();
    });

    it("falls back to the literal |default: for the prefill when the active value is absent", async () => {
      const rc = new RequirementCollector(
        appWithActive({ other: "x" }),
        makePlugin(),
        executorWithActive() as any,
      );
      await rc.collect(
        "{{FIELD:project|default:Inbox|default-from:active}}",
      );

      expect(
        rc.requirements.get("FIELD:project|default:Inbox|default-from:active")
          ?.defaultValue,
      ).toBe("Inbox");
    });

    it("prefers the active value over the literal |default:", async () => {
      const rc = new RequirementCollector(
        appWithActive({ project: "Endeavor" }),
        makePlugin(),
        executorWithActive() as any,
      );
      await rc.collect(
        "{{FIELD:project|default:Inbox|default-from:active}}",
      );

      expect(
        rc.requirements.get("FIELD:project|default:Inbox|default-from:active")
          ?.defaultValue,
      ).toBe("Endeavor");
    });
  });
});

describe("RequirementCollector — named suggester (issue #148)", () => {
  it("keys a named suggester on the name and dedups with the reuse site", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect(
      "# {{VALUE:work,home,errand|name:category}}\ntags: #{{VALUE:category}}",
    );

    // Exactly one requirement, keyed by the name, rendered as a dropdown.
    expect(rc.requirements.has("category")).toBe(true);
    expect(rc.requirements.get("category")).toMatchObject({
      id: "category",
      type: "dropdown",
      options: ["work", "home", "errand"],
    });
    // No stray requirement under the option-list string.
    expect(rc.requirements.has("work,home,errand")).toBe(false);
  });

  it("upgrades a reuse-first requirement to a dropdown (order-independent)", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    // Bare reuse appears BEFORE the definition.
    await rc.collect(
      "tags: #{{VALUE:category}}\ntitle: {{VALUE:work,home|name:category}}",
    );

    expect(rc.requirements.get("category")).toMatchObject({
      type: "dropdown",
      options: ["work", "home"],
    });
  });

  it("upgrades across separate scanned strings (filename then body)", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:category}}"); // filename: reuse first
    await rc.collect("{{VALUE:a,b,c|name:category}}"); // body: definition

    expect(rc.requirements.get("category")).toMatchObject({
      type: "dropdown",
      options: ["a", "b", "c"],
    });
  });

  it("records a custom-input named list as a suggester", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:a,b|name:category|custom}}");

    expect(rc.requirements.get("category")).toMatchObject({
      type: "suggester",
      options: ["a", "b"],
    });
    expect(rc.requirements.get("category")?.suggesterConfig).toMatchObject({
      allowCustomInput: true,
    });
  });
});

describe("RequirementCollector - which placeholder decides a shared field", () => {
	const collect = async (...texts: string[]) => {
		const rc = createCollector();
		for (const text of texts) await rc.collect(text);
		return [...rc.requirements.values()];
	};

	it("keeps the first list's labels when a second list reuses the name", async () => {
		expect(await collect("{{VALUE:a,b|name:size}} {{VALUE:x,y|name:size|text:Ex,Why}}")).toEqual([
			expect.objectContaining({ id: "size", options: ["a", "b"], displayOptions: undefined }),
		]);
	});

	it("drops a default that the list a later text defines does not offer", async () => {
		const withList = (list: string) => collect("{{VALUE:size|default:huge}}", `{{VALUE:${list}|name:size}}`);

		expect(await withList("a,b")).toEqual([expect.objectContaining({ type: "dropdown", defaultValue: undefined })]);
		expect(await withList("a,huge")).toEqual([expect.objectContaining({ defaultValue: "huge" })]);
		// A list that takes any text keeps it.
		expect((await collect("{{VALUE:size|default:huge}}", "{{VALUE:a,b|name:size|custom}}"))[0].defaultValue).toBe("huge");
	});

	it("keeps the default picks of a multi-select whose name is used again", async () => {
		const list = "{{VALUE:a,b,c|name:tags|multi|default:a, b}}";

		for (const texts of [[`${list} {{VALUE:tags}}`], [list, "{{VALUE:tags}}"], [`${list} ${list}`], ["{{VALUE:a,b,c|name:tags|multi}}", "{{VALUE:tags|default:a, b}}"], ["{{VALUE:tags|default:a, b}}", "{{VALUE:a,b,c|name:tags|multi}}"]]) {
			expect(await collect(...texts), texts.join(" + ")).toEqual([
				expect.objectContaining({ id: "tags", type: "suggester", options: ["a", "b", "c"], defaultValue: "a, b" }),
			]);
		}
	});

	it("shows a typed list for its name, whichever text defines it, with the default's entries", async () => {
		const list = '{{VALUE:aliases|multi|default:"Doe, Jane", JD}}';
		const field = expect.objectContaining({
			id: "aliases", label: "aliases", type: "suggester", options: [], defaultValues: ["Doe, Jane", "JD"], multiEmit: "text",
			suggesterConfig: { allowCustomInput: true, caseSensitive: true, multiSelect: true },
		});

		for (const texts of [[list], [`${list} {{VALUE:aliases}}`], ["{{VALUE:aliases}}", list], ['{{VALUE:aliases|default:"Doe, Jane", JD}}', "{{VALUE:aliases|multi}}"], [list, list]]) {
			expect(await collect(...texts), texts.join(" + ")).toEqual([field]);
		}
		expect(await collect("{{VALUE:aliases|multi}}")).toEqual([expect.not.objectContaining({ defaultValues: expect.anything() })]);
	});

	it("shows an option list rather than the typed list of its name", async () => {
		for (const texts of [["{{VALUE:tags|multi}}", "{{VALUE:a,b|name:tags|multi}}"], ["{{VALUE:a,b|name:tags|multi}}", "{{VALUE:tags|multi}}"]]) {
			expect(await collect(...texts)).toEqual([expect.objectContaining({ id: "tags", options: ["a", "b"] })]);
		}
	});

	it("keeps the property picker that asks before a list of the same name", async () => {
		// In one text a named FIELD asks before the named VALUEs.
		for (const texts of [["{{VALUE:a,b|name:client}} {{FIELD:client|name:client}}"], ["{{FIELD:client|name:client}}", "{{VALUE:a,b|name:client}}"]]) {
			expect(await collect(...texts)).toEqual([
				expect.objectContaining({ id: "client", type: "field-suggest", fieldSpecifier: "client|name:client" }),
			]);
		}
	});

	it("reuses an unlabelled list's answer for the same list with a label, as the run does", async () => {
		expect((await collect("{{VALUE:a,b}} {{VALUE:a,b|label:Pick}}")).map(({ id }) => id)).toEqual(["a,b"]);
		expect(await collect("{{VALUE:a,b|label:Pick}} {{VALUE:a,b}}")).toHaveLength(2);
	});

	it("offers a time when any use of a date writes one", async () => {
		expect(await collect("{{VDATE:when}} {{VDATE:when|time}}")).toEqual([
			expect.objectContaining({ withTime: true, dateFormat: "YYYY-MM-DD HH:mm" }),
		]);
		expect(await collect("{{VDATE:when,DD.MM}} {{VDATE:when,HH:mm|time}}")).toEqual([
			expect.objectContaining({ withTime: true, dateFormat: "DD.MM" }),
		]);
	});

	it("does not guess what a macro in a picker's folder will return", async () => {
		const app = makeApp();
		app.vault.getMarkdownFiles = () => [];
		const rc = new RequirementCollector(app, makePlugin());

		await rc.collect("{{FILE:People/{{MACRO:pick team}}}}");

		expect([...rc.requirements.values()]).toEqual([expect.objectContaining({ label: "File from People/…", runtimeOnly: true })]);
	});

	it("reads no included template in a template's path, as the run includes none there", async () => {
		const app = makeApp();
		app.vault.getAbstractFileByPath = (path: string) => Object.assign(new TFile(), { path });
		app.vault.cachedRead = async () => "{{VALUE:inside}}";
		const rc = new RequirementCollector(app, makePlugin());

		await rc.collect("{{TEMPLATE:Part.md}} {{VALUE:path}}", "templatePath");
		expect([...rc.requirements.keys()]).toEqual(["path"]);
		await rc.collect("{{TEMPLATE:Part.md}}", "noteTitle");
		expect([...rc.requirements.keys()]).toEqual(["path", "inside"]);
	});

	it("never shows the marks it leaves in the text", async () => {
		const fields = await collect("{{VALUE:x|default:{{CLIPBOARD}}|label:{{MACRO:m}}}} {{VALUE|default:a {{CLIPBOARD}}}} {{FIELD:{{VALUE:x}}|name:f}}");
		expect(fields.map(({ id }) => id)).toEqual(["x", "value", "f"]);
		expect(JSON.stringify(fields)).not.toMatch(/[\uFDD0-\uFDEF]/);
	});

	it.each([
		["{{VALUE:a}} {{VALUE:}}", " {{VALUE:}}"],
		// The message quotes ten characters, which can start inside a mark.
		["{{VALUE:a}}12345678{{VALUE:}}", "12345678{{VALUE:}}"],
		["{{VALUE:a}}123456789{{VALUE:}}", "123456789{{VALUE:}}"],
	])("names the malformed placeholder in %s without the marks", async (text, quoted) => {
		await expect(collect(text)).rejects.toThrow(`Invalid syntax in: "${quoted}..."`);
	});

	it("waits for the run when only the label of a plain {{VALUE}} holds an answer", async () => {
		expect(await collect("{{VALUE|label:About {{MACRO:m}}}}")).toEqual([
			expect.objectContaining({ id: "value", runtimeOnly: true }),
		]);
	});

	it("lists no {{VALUE}}, FIELD or math prompt that is answered up front", async () => {
		const executor = { variables: new Map<string, unknown>([["value", "text"], ["mvalue", "2"], ["FIELD:status", "open"]]) };
		const rc = new RequirementCollector(makeApp(), makePlugin(), executor as never);

		await rc.collect("{{VALUE}} {{MVALUE}} {{FIELD:status}} {{VALUE:left}}");
		expect([...rc.requirements.keys()]).toEqual(["left"]);
	});
});

describe("RequirementCollector — optional fields (issue #1259)", () => {
  it("flags a VALUE requirement optional when its only occurrence is flagged", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:note|optional}}");

    expect(rc.requirements.get("note")?.optional).toBe(true);
  });

  it("applies the AND rule across VALUE occurrences", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:note|optional}} and {{VALUE:note}}");

    expect(rc.requirements.get("note")?.optional).toBe(false);
  });

  it("collects optional VDATE requirements via the textual scan", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("Due: {{VDATE:due,YYYY-MM-DD|optional}}");

    expect(rc.requirements.get("due")).toMatchObject({
      type: "date",
      dateFormat: "YYYY-MM-DD",
      optional: true,
    });
  });

  it("keeps the VDATE default while reading the flag", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VDATE:due,YYYY-MM-DD|tomorrow|optional}}");

    expect(rc.requirements.get("due")).toMatchObject({
      defaultValue: "tomorrow",
      optional: true,
    });
  });

  it("keeps a VDATE a date field when {{VALUE:<name>}} reuses it in the same string", async () => {
    // The run replaces VDATEs before named VALUEs, so the date prompt comes
    // first and the VALUE reuses its answer, wherever the VALUE sits.
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect(
      "Starts {{VALUE:due}}\n- [ ] Throw 📅 {{VDATE:due,YYYY-MM-DD}}\n- [ ] Ship 📅 {{VALUE:due}}",
    );

    expect(rc.requirements.get("due")).toMatchObject({
      type: "date",
      dateFormat: "YYYY-MM-DD",
    });

    const withList = new RequirementCollector(makeApp(), makePlugin());
    await withList.collect(
      "{{VDATE:due,YYYY-MM-DD}} {{VALUE:low,high|name:due|default:high}}",
    );
    expect(withList.requirements.get("due")).toMatchObject({ type: "date" });
    expect(withList.requirements.get("due")?.options).toBeUndefined();
    expect(withList.requirements.get("due")?.defaultValue).toBeUndefined();

    // The run matches the name case-insensitively: one date field, not two.
    const otherCase = new RequirementCollector(makeApp(), makePlugin());
    await otherCase.collect("{{VDATE:Due,YYYY-MM-DD}} {{VALUE:due}}");
    expect([...otherCase.requirements.keys()]).toEqual(["Due"]);
    expect(otherCase.requirements.get("Due")).toMatchObject({ type: "date" });
  });

  it("asks for a date when a plain {{VALUE:<name>}} in an earlier string reuses a later VDATE", async () => {
    // The file name is scanned first; the VDATE in the body parses its answer.
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:due}} report", "noteTitle");
    await rc.collect("Due: {{VDATE:due,DD.MM.YYYY|tomorrow}}");

    expect([...rc.requirements.keys()]).toEqual(["due"]);
    expect(rc.requirements.get("due")).toMatchObject({
      type: "date",
      dateFormat: "DD.MM.YYYY",
      defaultValue: "tomorrow",
    });

    // The VDATE looks its name up exactly, so another case is a second prompt.
    const otherCase = new RequirementCollector(makeApp(), makePlugin());
    await otherCase.collect("{{VALUE:Due}} report", "noteTitle");
    await otherCase.collect("Due: {{VDATE:due,DD.MM.YYYY}}");
    expect([...otherCase.requirements.keys()]).toEqual(["Due", "due"]);
    expect(otherCase.requirements.get("Due")?.type).toBe("text");
  });

  it("keeps VDATEs whose names differ only in case apart, as the run does", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VDATE:Start,YYYY-MM-DD}} {{VDATE:start,YYYY-MM-DD}}");

    expect([...rc.requirements.keys()]).toEqual(["Start", "start"]);

    // A reuse picks the exact name first.
    await rc.collect("{{VALUE:start}}", "noteTitle");
    expect(rc.requirements.get("start")?.pathContext).toBe(true);
    expect(rc.requirements.get("Start")?.pathContext).toBeFalsy();

    // Two case-insensitive matches are ambiguous: the VALUE asks for itself.
    await rc.collect("{{VALUE:START}}");
    expect(rc.requirements.get("START")?.type).toBe("text");
  });

  it("applies the AND rule across VDATE occurrences and scan calls", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VDATE:due,YYYY-MM-DD|optional}}");
    await rc.collect("Week: {{VDATE:due,gggg-[W]WW}}");

    expect(rc.requirements.get("due")?.optional).toBe(false);
  });

  it("keeps option-list and custom tokens optional-aware", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect("{{VALUE:low,med,high|optional}}");

    expect(rc.requirements.get("low,med,high")).toMatchObject({
      type: "dropdown",
      optional: true,
    });
  });

  // #239: commas inside a quoted option must survive the preflight (one-page) path.
  it("collects a quoted-comma option as a single dropdown entry", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect('{{VALUE:"a, b",c}}');

    const dropdown = Array.from(rc.requirements.values()).find(
      (r) => r.type === "dropdown",
    );
    expect(dropdown?.options).toEqual(["a, b", "c"]);
  });

  it("collects quoted-comma text labels aligned with their items", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect('{{VALUE:high,"a, b"|text:"High, urgent","A or B"}}');

    const dropdown = Array.from(rc.requirements.values()).find(
      (r) => r.type === "dropdown",
    );
    expect(dropdown?.options).toEqual(["high", "a, b"]);
    expect(dropdown?.displayOptions).toEqual(["High, urgent", "A or B"]);
  });

  it("a single quoted option records a text field, not a dropdown (preflight == runtime)", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect('{{VALUE:"a, b"}}');

    expect(rc.requirements.get('"a, b"')?.type).toBe("text");
  });

  it("preserves a quoted-comma default when a reuse precedes the option-list definition", async () => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    // Option-less reuse recorded first, then the named definition upgrades it to
    // a dropdown — the quoted default must unwrap to match an unquoted option.
    await rc.collect(
      '{{VALUE:category|default:"a, b"}} {{VALUE:c,"a, b"|name:category}}',
    );

    expect(rc.requirements.get("category")).toMatchObject({
      type: "dropdown",
      options: ["c", "a, b"],
      defaultValue: "a, b",
    });
  });
});

describe("RequirementCollector property types (#757)", () => {
  const run = async (template: string) => {
    const rc = new RequirementCollector(makeApp(), makePlugin());
    await rc.collect(template);
    return Object.fromEntries(
      Array.from(rc.requirements.values()).map((r) => [r.id, r]),
    );
  };

  it("maps |type:number to a number field", async () => {
    const byId = await run("{{VALUE:rating|type:number|min:1|max:10|step:1}}");
    expect(byId["rating"].type).toBe("number");
    expect(byId["rating"].numericConfig).toEqual({ min: 1, max: 10, step: 1 });
  });

  it("maps |type:slider to a slider field with config", async () => {
    const byId = await run("{{VALUE:rating|type:slider|min:1|max:10|step:1}}");
    expect(byId["rating"]).toMatchObject({
      type: "slider",
      numericConfig: { min: 1, max: 10, step: 1 },
      sliderConfig: { min: 1, max: 10, step: 1 },
    });
  });

  it("falls back to a number field for invalid slider config", async () => {
    const byId = await run("{{VALUE:rating|type:slider|max:10}}");
    expect(byId["rating"]).toMatchObject({
      type: "number",
      numericConfig: { max: 10 },
    });
    expect(byId["rating"].sliderConfig).toBeUndefined();
  });

  it("maps unnamed VALUE type:slider to a slider field", async () => {
    const byId = await run("{{VALUE|type:slider|min:1|max:10|default:5}}");
    expect(byId["value"]).toMatchObject({
      type: "slider",
      defaultValue: "5",
      sliderConfig: { min: 1, max: 10, step: 1 },
    });
  });

  it("maps |type:checkbox to a true/false dropdown", async () => {
    const byId = await run("{{VALUE:done|type:checkbox}}");
    expect(byId["done"].type).toBe("dropdown");
    expect(byId["done"].options).toEqual(["true", "false"]);
  });

  it("maps |multi to a multi-select suggester", async () => {
    const byId = await run("{{VALUE:a,b,c|multi}}");
    const req = byId["a,b,c"];
    expect(req.type).toBe("suggester");
    expect(req.suggesterConfig?.multiSelect).toBe(true);
    expect(req.multiEmit).toBe("text");
  });

  it("carries |multi:linklist and |multi|custom config", async () => {
    const link = await run("{{VALUE:a,b|multi:linklist}}");
    expect(link["a,b"].multiEmit).toBe("linklist");
    const custom = await run("{{VALUE:a,b|multi|custom}}");
    expect(custom["a,b"].suggesterConfig).toMatchObject({
      multiSelect: true,
      allowCustomInput: true,
    });
  });
});
