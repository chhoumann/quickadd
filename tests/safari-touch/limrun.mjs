import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";

// Synchronous commands let the exit hook finish cleanup even on uncaught errors.
// A separate process group keeps Ctrl-C out of create and delete.
const options = {
	env: { ...process.env, LIM_DAEMON: "false" },
	detached: true,
};

/** @param {...string} args */
function lim(...args) {
	const { error, status, stdout } = spawnSync("lim", ["ios", ...args], options);
	if (error && "code" in error && error.code === "ENOENT") {
		throw Error("Install the Limrun CLI (lim) and run lim login.");
	}
	if (status !== 0) throw Error(`lim ios ${args[0]} failed. Check lim login and iOS access.`);
	if (!args.includes("--json")) return;
	// CLI output can contain credentials, including in JSON parse errors.
	try {
		return JSON.parse(stdout.toString());
	} catch {
		throw Error(`Invalid JSON from lim ios ${args[0]}`);
	}
}

/** @param {{metadata?: {id?: string}}} instance */
function instanceId(instance) {
	const id = instance?.metadata?.id;
	if (typeof id !== "string" || !/^\w[\w-]*$/.test(id)) throw Error("Invalid simulator ID");
	return id;
}

const label = `check=qa-safari-touch-${randomUUID()}`;

function lookup() {
	const matches = lim("list", "--all", "--label-selector", label, "--json");
	if (!Array.isArray(matches) || matches.length > 1 || (matches.length && !matches[0])) {
		throw Error("Unexpected simulator inventory");
	}
	return matches[0];
}

/** @param {string} id */
function deleteSimulator(id) {
	// A delete response alone cannot confirm termination. Retry failed requests
	// up to the sandbox's hard lifetime, checking inventory before another delete.
	const deadline = Date.now() + 5 * 60_000;
	let deleted = false;
	do {
		if (id && !deleted) {
			try {
				lim("delete", id);
				deleted = true;
			} catch {
				console.error("Delete failed, checking simulator state");
			}
		}
		try {
			const match = lookup();
			if (!match) return console.log("Sandbox absent");
			// Even a failed create can have allocated the labeled instance.
			const matchId = instanceId(match);
			if (!id) id = matchId;
			if (matchId !== id) throw Error("Unexpected simulator ID");
			if (match.status?.state?.toLowerCase() === "terminated") {
				return console.log("Sandbox terminated");
			}
		} catch {
			console.error("Could not verify simulator state, retrying");
		}
		// Avoid a busy poll in the synchronous exit hook.
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
	} while (Date.now() < deadline);
	throw Error("Simulator still active");
}

/** @param {string} endpoint */
export function startSimulator(endpoint) {
	if (lookup()) throw Error("Simulator label already in use");
	console.log(`Starting iOS simulator (${label})`);
	let id = "";
	const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
	for (const [signal, code] of Object.entries(signals)) {
		process.on(signal, () => process.exit(code));
	}
	process.once("exit", () => {
		if (id) {
			try {
				lim("tunnel", "stop", "--id", id);
				console.log("Tunnel stopped");
			} catch {
				console.error("Could not stop the tunnel");
				process.exitCode = 1;
			}
		}
		try {
			deleteSimulator(id);
		} catch {
			console.error(`Verify cleanup manually: lim ios list --all --label-selector ${label}`);
			process.exitCode = 1;
		}
	});

	id = instanceId(lim("create", "--label", label, "--model", "iphone", "--os-version", "26",
		"--hard-timeout", "5m", "--no-open", "--json"));
	/** @param {...string} args */
	const ios = (...args) => lim(...args, "--id", id);
	ios("tunnel", "--selector", endpoint, "--no-inspect", "--detach");
	return ios;
}
