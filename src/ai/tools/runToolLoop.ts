/**
 * Provider-agnostic agentic tool loop; every Obsidian/provider touch point is
 * injected. Each step runs every tool call (one result per call id) and repeats
 * until the model stops. The last allowed step forces toolChoice:'none' so the
 * run ends on a text answer. Abort errors propagate; any other handler throw
 * becomes an `isError` result the model can recover from. The caller's step
 * budget bounds cost, and results are cut only where the model's context
 * window (or a byte budget the caller sets) has no room for them.
 */
import type {
	NormalizedChatRequest,
	NormalizedMessage,
	NormalizedToolCall,
	NormalizedToolDefinition,
	NormalizedToolResult,
} from "./NormalizedTools";
import type { ParsedChatResult } from "./providerToolMapping";
import { estimateTokenCount } from "../tokenEstimator";

export interface ToolEntry {
	definition: NormalizedToolDefinition;
	execute: (
		args: Record<string, unknown>,
		ctx: { toolCallId: string; toolName: string; abortSignal?: AbortSignal },
	) => unknown;
	readOnly?: boolean;
}

type LoopFinishReason =
	| "stop"
	| "length"
	| "max-steps"
	| "aborted"
	| "context-overflow";

export interface LoopStep {
	stepNumber: number;
	text: string;
	toolCalls: NormalizedToolCall[];
	toolResults: NormalizedToolResult[];
	finishReason: string;
	usage: ParsedChatResult["usage"];
}

export interface RunToolLoopResult {
	text: string;
	steps: LoopStep[];
	finishReason: LoopFinishReason;
	usage: { promptTokens: number; completionTokens: number; totalTokens: number };
	messages: NormalizedMessage[];
	/** The final dispatched turn (so the caller can parse structured output). */
	finalTurn: ParsedChatResult;
}

export interface RunToolLoopDeps {
	/** The initial request (messages already seeded with system + first user turn). */
	request: NormalizedChatRequest;
	/** Send one turn. `isFinalStep` lets the provider omit tools (Gemini+schema) / force no tool use. */
	dispatch: (
		req: NormalizedChatRequest,
		ctx: { isFinalStep: boolean },
	) => Promise<ParsedChatResult>;
	getTool: (name: string) => ToolEntry | undefined;
	/**
	 * Decide + gate one call. Return true to run it, false to decline (→ isError
	 * result). THROW (MacroAbortError/UserCancelError) to abort the whole run.
	 */
	confirm: (call: NormalizedToolCall, tool: ToolEntry) => Promise<boolean>;
	validateArgs: (tool: ToolEntry, args: Record<string, unknown>) => string | null;
	/** True if the error must propagate and kill the macro (abort/cancel). */
	isAbortError: (e: unknown) => boolean;
	/** True if a dispatch error is an input-context-window overflow (→ graceful stop). */
	isContextOverflow?: (e: unknown) => boolean;
	/** Re-checked at the top of every step after the first; true → graceful stop. */
	isOnlineDisabled?: () => boolean;
	/**
	 * Evaluated after each tool-execution step (backs AI-SDK `stopWhen`/`hasToolCall`).
	 * Returning true makes the NEXT step the forced-final text turn. The `maxSteps`
	 * budget always applies on top of this.
	 */
	shouldStop?: (info: { steps: LoopStep[] }) => boolean;
	onStepFinish?: (step: LoopStep) => void | Promise<void>;
	maxSteps: number;
	/** Per-tool-result byte budget (truncate + marker). Unlimited when omitted. */
	maxResultBytes?: number;
	/** Budget for bytes uploaded across all turns. Unlimited when omitted. */
	maxTranscriptBytes?: number;
	/**
	 * Estimated tokens of new input the model's context still takes once
	 * `usedTokens` are in it. Omitted when the context window is unknown; the
	 * provider then enforces it.
	 */
	inputRoom?: (usedTokens: number) => number;
	/** Checked before every turn and tool call; throws its reason once aborted. */
	abortSignal?: AbortSignal;
}

function byteLength(s: string): number {
	return new TextEncoder().encode(s).length;
}

/**
 * The whole transcript is re-sent every turn, so uploaded bytes are the
 * cumulative size of all messages across turns. Wire framing is ignored.
 */
function transcriptBytes(messages: NormalizedMessage[]): number {
	return transcriptTexts(messages).reduce((n, text) => n + byteLength(text), 0);
}

function transcriptTexts(messages: NormalizedMessage[]): string[] {
	const texts: string[] = [];
	for (const m of messages) {
		if (m.role === "tool") {
			for (const r of m.results) texts.push(r.content);
			continue;
		}
		texts.push(m.content);
		if (m.role === "assistant" && m.toolCalls) {
			for (const c of m.toolCalls) {
				if (typeof c.rawArgs === "string") texts.push(c.rawArgs);
				else if (c.args) {
					try {
						texts.push(JSON.stringify(c.args));
					} catch {
						/* unserializable args — skip; can't be uploaded as JSON anyway */
					}
				}
			}
		}
	}
	return texts;
}

/** Tokens in the context after `turn`: the provider's count, else an estimate. */
function contextTokensAfter(
	turn: ParsedChatResult,
	request: NormalizedChatRequest,
	messages: NormalizedMessage[],
): number {
	const { promptTokens, completionTokens } = turn.usage;
	if (promptTokens > 0) return promptTokens + completionTokens;
	const tools = request.tools ? [JSON.stringify(request.tools)] : [];
	return [...tools, ...transcriptTexts(messages)].reduce(
		(n, text) => n + estimateTokenCount(text),
		0,
	);
}

/** Coerce a handler return value to a string for the wire, crash-safe and cut to `fits`. */
export function stringifyToolResult(
	value: unknown,
	fits: (content: string) => boolean = () => true,
): { content: string; isError: boolean } {
	let s: string | undefined;
	if (typeof value === "string") s = value;
	else if (value === null || value === undefined) s = '{"ok":true}';
	else {
		try {
			s = JSON.stringify(value);
		} catch {
			s = undefined;
		}
	}
	// JSON.stringify gives undefined, without throwing, for a function or symbol.
	if (typeof s !== "string") {
		return {
			content: "tool returned a value that could not be serialized",
			isError: true,
		};
	}
	if (!fits(s)) {
		// The marker counts too. Binary search for the longest prefix that fits.
		const marker = " ...[truncated: no room for the rest; ask for a smaller range or page]";
		if (!fits(marker)) return { content: "", isError: false };
		let low = 0;
		let high = s.length;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (fits(s.slice(0, middle) + marker)) low = middle;
			else high = middle - 1;
		}
		// Never cut a surrogate pair in two.
		const lastCode = s.charCodeAt(low - 1);
		if (lastCode >= 0xd800 && lastCode <= 0xdbff) low--;
		s = s.slice(0, low) + marker;
	}
	return { content: s, isError: false };
}

export async function runToolLoop(
	deps: RunToolLoopDeps,
): Promise<RunToolLoopResult> {
	const maxSteps = Math.max(1, Math.floor(deps.maxSteps));

	const messages: NormalizedMessage[] = [...deps.request.messages];
	const steps: LoopStep[] = [];
	const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
	let uploadedBytes = 0;
	let contextTokens = 0;
	let forceFinal = false;
	let lastTurn: ParsedChatResult | null = null;

	for (let step = 0; step < maxSteps; step++) {
		deps.abortSignal?.throwIfAborted();
		if (step > 0 && deps.isOnlineDisabled?.()) {
			return finish("aborted");
		}

		// Final because the step budget ran out, or because stopWhen, the byte
		// budget or a full context forced it; only the budget reports 'max-steps'.
		const budgetForcedFinal = step === maxSteps - 1;
		const isFinalStep = forceFinal || budgetForcedFinal;
		const turnReq: NormalizedChatRequest = {
			...deps.request,
			messages,
			...(isFinalStep ? { toolChoice: "none" as const } : {}),
		};

		// The full transcript is re-sent, so small results add up across turns.
		if (deps.maxTranscriptBytes !== undefined) uploadedBytes += transcriptBytes(messages);

		let turn: ParsedChatResult;
		try {
			turn = await deps.dispatch(turnReq, { isFinalStep });
		} catch (e) {
			// A growing transcript can overflow the context window. Stop with what
			// we have; no tool_use is dangling here.
			if (deps.isContextOverflow?.(e)) return finish("context-overflow");
			throw e;
		}
		lastTurn = turn;
		usage.promptTokens += turn.usage.promptTokens;
		usage.completionTokens += turn.usage.completionTokens;
		usage.totalTokens += turn.usage.totalTokens;

		if (
			turn.normalizedStopReason !== "tool_calls" ||
			turn.toolCalls.length === 0 ||
			isFinalStep
		) {
			steps.push({
				stepNumber: step,
				text: turn.content,
				toolCalls: turn.toolCalls,
				toolResults: [],
				finishReason: turn.rawStopReason,
				usage: turn.usage,
			});
			await deps.onStepFinish?.(steps[steps.length - 1]);
			// 'length' is a provider cutoff and wins. Otherwise 'max-steps' only
			// when the step ceiling cut off a tool-using run; a model that stopped,
			// a single-turn answer, or a stopWhen/byte-forced wrap-up is 'stop'.
			const reason: LoopFinishReason =
				turn.normalizedStopReason === "length"
					? "length"
					: budgetForcedFinal && !forceFinal && step > 0
						? "max-steps"
						: "stop";
			return finish(reason);
		}

		messages.push({
			role: "assistant",
			content: turn.content,
			toolCalls: turn.toolCalls,
			providerRaw: turn.providerRaw,
		});

		contextTokens = contextTokensAfter(turn, deps.request, messages);

		// Resolve EVERY tool call to exactly one result (in id order, sequential).
		const results: NormalizedToolResult[] = [];
		for (const call of turn.toolCalls) {
			deps.abortSignal?.throwIfAborted();
			const result = await resolveCall(call);
			contextTokens += estimateTokenCount(result.content);
			results.push(result);
		}
		messages.push({ role: "tool", results });

		steps.push({
			stepNumber: step,
			text: turn.content,
			toolCalls: turn.toolCalls,
			toolResults: results,
			finishReason: turn.rawStopReason,
			usage: turn.usage,
		});
		await deps.onStepFinish?.(steps[steps.length - 1]);

		if (deps.maxTranscriptBytes !== undefined && uploadedBytes > deps.maxTranscriptBytes) forceFinal = true;
		if (deps.inputRoom && deps.inputRoom(contextTokens) <= 0) forceFinal = true;
		if (deps.shouldStop?.({ steps })) forceFinal = true;
	}

	// Safety net (the forced-final step normally returns from inside the loop).
	return finish("max-steps");

	function finish(reason: LoopFinishReason): RunToolLoopResult {
		return {
			text: lastTurn?.content ?? "",
			steps,
			finishReason: reason,
			usage,
			messages,
			finalTurn:
				lastTurn ?? {
					content: "",
					toolCalls: [],
					normalizedStopReason: "stop",
					rawStopReason: "",
					usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
				},
		};
	}

	async function resolveCall(
		call: NormalizedToolCall,
	): Promise<NormalizedToolResult> {
		if (call.parseError) {
			return errResult(call, "could not parse the tool arguments as JSON");
		}
		const tool = deps.getTool(call.name);
		if (!tool) {
			return errResult(call, `unknown tool "${call.name}"`);
		}
		const args = call.args ?? {};
		const schemaError = deps.validateArgs(tool, args);
		if (schemaError) {
			return errResult(call, `invalid arguments: ${schemaError}`);
		}
		// confirm() throws on a hard cancel/abort (propagates and kills the macro).
		const allowed = await deps.confirm(call, tool);
		if (!allowed) {
			return errResult(call, "tool call denied by user");
		}
		// Approval can take minutes, and most tools don't watch the signal.
		deps.abortSignal?.throwIfAborted();
		let raw: unknown;
		try {
			raw = await tool.execute(args, {
				toolCallId: call.id,
				toolName: call.name,
				abortSignal: deps.abortSignal,
			});
		} catch (e) {
			deps.abortSignal?.throwIfAborted();
			if (deps.isAbortError(e)) throw e;
			return errResult(
				call,
				`tool execution failed: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
		const maxBytes = deps.maxResultBytes ?? Number.POSITIVE_INFINITY;
		const room = deps.inputRoom?.(contextTokens) ?? Number.POSITIVE_INFINITY;
		const { content, isError } = stringifyToolResult(
			raw,
			(text) => byteLength(text) <= maxBytes && estimateTokenCount(text) <= room,
		);
		return { toolCallId: call.id, name: call.name, content, isError };
	}

	function errResult(
		call: NormalizedToolCall,
		message: string,
	): NormalizedToolResult {
		return { toolCallId: call.id, name: call.name, content: message, isError: true };
	}
}
