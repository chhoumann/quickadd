import { beforeEach, describe, expect, it } from "vitest";
import {
	beginAIRequestLogEntry,
	clearAIRequestLogEntries,
	finishAIRequestLogEntry,
	getAIRequestLogEntries,
	getAIRequestLogEntryById,
} from "./requestLog";

describe("AI request log", () => {
	beforeEach(clearAIRequestLogEntries);

	it("keeps every request of the session", () => {
		const ids = Array.from({ length: 60 }, (_, i) => {
			const id = beginAIRequestLogEntry({
				provider: "P", endpoint: "https://x", model: "m", systemPrompt: "", prompt: `${i}`, modelOptions: {},
			});
			finishAIRequestLogEntry(id, { status: "success" });
			return id;
		});

		expect(getAIRequestLogEntryById(ids[0])?.prompt).toBe("0");
		expect(getAIRequestLogEntries()).toHaveLength(10);
		expect(getAIRequestLogEntries(Infinity).map((entry) => entry.prompt)[59]).toBe("0");
	});
});
