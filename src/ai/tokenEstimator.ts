const ASCII_BYTES_PER_TOKEN_ESTIMATE = 4;
const MIXED_BYTES_PER_TOKEN_ESTIMATE = 3;

export function estimateTokenCount(text: string): number {
	if (text.length === 0) return 0;

	const bytes = new TextEncoder().encode(text).length;
	let hasNonAscii = false;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) > 127) {
			hasNonAscii = true;
			break;
		}
	}
	const bytesPerToken = hasNonAscii
		? MIXED_BYTES_PER_TOKEN_ESTIMATE
		: ASCII_BYTES_PER_TOKEN_ESTIMATE;

	return Math.max(1, Math.ceil(bytes / bytesPerToken));
}

interface ContextUse {
	/** The model's context window. */
	contextTokens: number;
	/** Already spoken for: instructions, tool definitions, earlier turns. */
	usedTokens: number;
	/** Output tokens the request asks for; the provider sets them aside. */
	requestedOutputTokens?: number;
	/** The model's output cap, when the request asks for no specific amount. */
	maxOutputTokens?: number;
}

/**
 * Tokens of new input that still fit the context window next to the reply.
 * Without a requested amount, the reply gets the model's whole output cap, but
 * no more room than the input: many models list a cap as large as the window.
 */
export function estimateInputRoom(use: ContextUse): number {
	const free = Math.max(0, Math.floor(use.contextTokens - use.usedTokens));
	if (use.requestedOutputTokens !== undefined) {
		return Math.max(0, free - use.requestedOutputTokens);
	}
	return Math.max(
		Math.floor(free / 2),
		free - (use.maxOutputTokens ?? Number.POSITIVE_INFINITY),
	);
}
