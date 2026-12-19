import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));

function tsconfig(include: string[]): string {
	return JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", lib: ["DOM", "ES2022"], strict: true, skipLibCheck: true }, include });
}

function withWorkspace(files: Record<string, string>, run: (workspace: string) => void): void {
	const temp = mkdtempSync(join(tmpdir(), "quickadd-svelte-check-"));
	const workspace = join(temp, "project");
	try {
		mkdirSync(workspace);
		symlinkSync(join(root, "node_modules"), join(temp, "node_modules"), process.platform === "win32" ? "junction" : "dir");
		copyFileSync(join(root, "svelte.config.mjs"), join(workspace, "svelte.config.mjs"));
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(workspace, name)), { recursive: true });
			writeFileSync(join(workspace, name), text);
		}
		run(workspace);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

function scripts(): Record<string, string> {
	return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
}

function runCheck(workspace: string): { status: number | null; output: string; diagnostics: string[] } {
	const [bin, ...args] = scripts().check.split(" ");
	expect(bin).toBe("svelte-check");
	const result = spawnSync(process.execPath, [join(root, "node_modules/svelte-check/bin/svelte-check"), ...args, "--output", "machine-verbose"], { cwd: workspace, encoding: "utf8", timeout: 30_000 });
	expect(result.error).toBeUndefined();
	const diagnostics = result.stdout.split("\n").flatMap(line => {
		const json = /^\d+ (\{.*\})$/.exec(line)?.[1];
		if (!json) return [];
		const { filename, code }: { filename: string; code: string | number } = JSON.parse(json);
		return [`${basename(filename)} ${code}`];
	});
	return { status: result.status, output: result.stdout + result.stderr, diagnostics };
}

it("fails Svelte checking on compiler warnings", () => {
	withWorkspace({
		"tsconfig.json": tsconfig(["*.svelte"]),
		"accessibility.svelte": "<div onclick={() => {}}>X</div>",
		"unused-css.svelte": "<p>X</p><style>.unused { color: red; }</style>",
	}, workspace => {
		const { status, output, diagnostics } = runCheck(workspace);
		expect(status, output).toBe(1);
		expect(diagnostics).toEqual(expect.arrayContaining([
			"accessibility.svelte a11y_click_events_have_key_events",
			"unused-css.svelte css_unused_selector",
		]));
	});
}, 30_000);

it("fails Svelte checking on type errors, legacy reactivity, broken components, and missing components", () => {
	withWorkspace({
		"tsconfig.json": tsconfig(["*.ts", "*.svelte"]),
		"handler.svelte": '<script lang="ts">const {handler}: {handler: number} = $props();</script><button onclick={handler}>X</button>',
		"legacy.svelte": "<script>let n = 1; $: n = n + 1;</script>{n}",
		"unclosed.svelte": "{#if true}<p>X</p>",
		"entry.ts": 'export { default as Deleted } from "./Deleted.svelte";',
	}, workspace => {
		const { status, output, diagnostics } = runCheck(workspace);
		expect(status, output).toBe(1);
		expect(diagnostics).toEqual(expect.arrayContaining([
			"handler.svelte 2322",
			"legacy.svelte legacy_reactive_statement_invalid",
			"unclosed.svelte block_unclosed",
			"entry.ts 2307",
		]));
	});
}, 30_000);

it("fails Svelte checking when the native TypeScript compiler cannot run or crashes", () => {
	const platformPackage = `@typescript/typescript-${process.platform}-${process.arch}`;
	withWorkspace({
		"tsconfig.json": tsconfig(["*.ts"]),
		"entry.ts": 'export { default as Probe } from "./Probe.svelte";',
		"Probe.svelte": '<script lang="ts">const n: number = 1;</script><p>{n}</p>',
	}, workspace => {
		const clean = runCheck(workspace);
		expect(clean.status, clean.output).toBe(0);

		// Shadow the installed launcher without its optional platform package.
		const modules = join(workspace, "node_modules");
		cpSync(join(root, "node_modules/@typescript/native"), join(modules, "@typescript/native"), { recursive: true, dereference: true });
		const missing = runCheck(workspace);
		expect(missing.status, missing.output).toBe(1);
		expect(missing.output).toContain(`Unable to resolve ${platformPackage}`);

		// A shell script cannot stand in for tsc.exe.
		if (process.platform === "win32") return;
		const fake = join(modules, platformPackage);
		mkdirSync(join(fake, "lib"), { recursive: true });
		writeFileSync(join(fake, "package.json"), JSON.stringify({ name: platformPackage }));
		writeFileSync(join(fake, "lib/tsc"), '#!/bin/sh\n: > "$0.started"\nkill -KILL $$\n');
		chmodSync(join(fake, "lib/tsc"), 0o755);
		const crashed = runCheck(workspace);
		expect(existsSync(join(fake, "lib/tsc.started")), crashed.output).toBe(true);
		expect(crashed.status, crashed.output).toBe(1);
		expect(crashed.output).not.toContain("COMPLETED");
	});
}, 60_000);

it("fails Svelte checking in lint with TS18003 when the tsconfig matches no input files", () => {
	withWorkspace({
		"tsconfig.json": tsconfig(["missing/*.ts"]),
		"entry.ts": "export const n = 1;",
	}, workspace => {
		const gate = new RegExp(/"\/(.+)\/"/.exec(scripts().lint)?.[1] ?? "$^");
		expect("check").toMatch(gate);
		const { status, output, diagnostics } = runCheck(workspace);
		expect(diagnostics, output).toContain("tsconfig.json 18003");
		expect(status, output).toBe(1);
	});
}, 30_000);
