import { useWorkerInstance } from "./workerInstance";

await useWorkerInstance(Number(process.env.VITEST_POOL_ID));
