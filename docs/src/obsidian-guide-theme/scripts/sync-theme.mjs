#!/usr/bin/env node
// Stamps this theme kit into a docs spoke, or checks a spoke's copy for drift.
//
//   node scripts/sync-theme.mjs <spoke>/docs/src/obsidian-guide-theme
//   node scripts/sync-theme.mjs --check <spoke>/docs/src/obsidian-guide-theme
//
// The copy must be byte-identical to this directory. Edit the kit here, in
// chhoumann/obsidian-guide, then sync it out. package.json and node_modules
// only exist so apps/tools can install the kit's dependencies in this repo,
// so they stay behind.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const kit = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const check = args[0] === '--check';
const target = args[check ? 1 : 0];

if (!target) {
	console.error('Usage: sync-theme.mjs [--check] <target-dir>');
	process.exit(2);
}

const dest = resolve(target);
if (dest === kit || dest.startsWith(`${kit}/`)) {
	console.error('Target must be outside the kit');
	process.exit(2);
}

const repoOnly = new Set(['node_modules', 'package.json']);
const synced = (path) => !repoOnly.has(relative(kit, path).split('/')[0]);

/** Relative path to SHA-256 for every file under `dir`. */
function digest(dir) {
	const files = new Map();
	const walk = (current) => {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const path = join(current, entry.name);
			if (current === dir && repoOnly.has(entry.name)) continue;
			if (entry.isDirectory()) walk(path);
			else files.set(relative(dir, path), createHash('sha256').update(readFileSync(path)).digest('hex'));
		}
	};
	walk(dir);
	return files;
}

if (check) {
	if (!existsSync(dest)) {
		console.error(`Missing ${dest}`);
		process.exit(1);
	}
	const want = digest(kit);
	const have = digest(dest);
	const drift = [
		...[...want.keys()].filter((path) => have.get(path) !== want.get(path)),
		...[...have.keys()].filter((path) => !want.has(path)),
	];
	if (drift.length > 0) {
		console.error(`Theme drift in ${dest}:\n${drift.map((path) => `  ${path}`).join('\n')}`);
		process.exit(1);
	}
	console.log(`${want.size} files match`);
} else {
	rmSync(dest, { recursive: true, force: true });
	cpSync(kit, dest, { recursive: true, filter: synced });
	console.log(`Copied ${digest(dest).size} files to ${dest}`);
}
