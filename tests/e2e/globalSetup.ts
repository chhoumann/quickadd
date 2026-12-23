import type { TestProject } from "vitest/node";
import { removeWorkerInstances } from "./workerInstance";

export default async function setup({ config }: TestProject) {
	const remove = () => removeWorkerInstances(config.maxWorkers);
	// A killed run leaves its instances behind, running an old main.js.
	await remove();
	return remove;
}
