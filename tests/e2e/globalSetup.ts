import { claimRun, mayStartExtraInstances, removeWorkerInstances } from "./runOwner.mjs";

export default async function setup() {
	const firstVault = process.env.OBSIDIAN_E2E_VAULT_PATH;
	if (!mayStartExtraInstances(firstVault)) return;
	const release = await claimRun(firstVault);
	// A killed run leaves its instances behind, running an old main.js.
	await removeWorkerInstances(firstVault);
	return async () => {
		await removeWorkerInstances(firstVault);
		release();
	};
}
