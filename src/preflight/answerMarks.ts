import type { answerWriter } from "src/formatters/fileNameDisplayFormatter";
import { protectUserText } from "src/formatters/helpers/userText";
import { type InputToken, inputTokensIn, reusedAnswerKey } from "src/formatters/inputTokens";
import { writesVaultPath } from "src/formatters/promptScope";

/**
 * A mark stands in the text where the run will write something the form does not
 * have yet: `U+FDD1 <number> U+FDD2`, without a number when no field asks for it.
 * The marks come out in the order the text reads, and a placeholder with a mark
 * inside it depends on that answer. The characters are Unicode noncharacters,
 * reserved for internal use like the one in helpers/userText.
 */
const MARK = /\uFDD1(\d*)\uFDD2/g;
export const UNKNOWN = "\uFDD1\uFDD2";
/** `U+FDD3 <number> U+FDD4` writes nothing. It keeps the place of a field whose placeholder is inside another one. */
const PLACE = /\uFDD3(\d+)\uFDD4/g;
const MARK_OR_PLACE = /[\uFDD1\uFDD3](\d+)[\uFDD2\uFDD4]/g;

export const hasMark = (text: string | undefined) => text?.includes("\uFDD1") ?? false;
export const withoutMarks = (text: string) => text.replace(MARK, "").replace(PLACE, "");
/** For an error's text, which can quote part of a mark. */
export const withoutPartsOfMarks = (text: string) => text.replace(/[\uFDD1\uFDD3]\d*[\uFDD2\uFDD4]?|\d*[\uFDD2\uFDD4]/g, "");
/** Keeps the places of the fields inside `text`, for a text that takes its place. */
export const placesOf = (text: string) => [...text.matchAll(MARK_OR_PLACE)].map(([, number]) => `\uFDD3${number}\uFDD4`).join("");
export const withoutPlaces = (token: InputToken) => reread(token, token.raw.replace(PLACE, ""));

/** `token` as it reads with `answer` where its marks stand, also when its labels then no longer match its list. */
export const withAnswer = (token: InputToken, answer: string) => reread(token, token.raw.replace(MARK, answer));

function reread(token: InputToken, raw: string): InputToken {
	return raw === token.raw ? token : inputTokensIn(raw, token.kind, () => true)[0];
}

type AnswerWriter = ReturnType<typeof answerWriter>;

/** An answer that names no folder or property to read from. */
export const isBlank = (answer: unknown) =>
	answer == null || (typeof answer === "string" && !answer.trim()) || (Array.isArray(answer) && answer.length === 0);

/** What the numbered marks of a choice's texts stand for. */
export class AnswerMarks {
	private readonly marked: Array<{ id: string; token: InputToken }> = [];

	/** The mark for `token`, which the field `id` asks for. */
	markFor(id: string, token: InputToken): string {
		const known = this.marked.findIndex((marked) => marked.id === id && marked.token.raw === token.raw);
		return `\uFDD1${known < 0 ? this.marked.push({ id, token }) - 1 : known}\uFDD2`;
	}

	/** The fields that ask for something in `text`, in the order it reads. */
	idsIn(text: string): string[] {
		return [...text.matchAll(MARK_OR_PLACE)].map(([, number]) => this.marked[Number(number)].id);
	}

	/** Every field whose answer `text` waits for, each after the ones it waits for itself. */
	idsBehind(text: string): string[] {
		return [...new Set([...text.matchAll(MARK)].filter(([, number]) => number).flatMap(([, number]) => {
			const { id, token } = this.marked[Number(number)];
			return [...this.idsBehind(token.raw), id];
		}))];
	}

	/** `text` with the placeholders its marks stand for, as the author wrote them. */
	asWritten(text: string): string {
		return text.replace(MARK, (_mark, number: string) => number ? this.asWritten(this.marked[Number(number)].token.raw) : "…");
	}

	/** `token` as the run reads it once it has `answers`, or undefined while one it needs is missing. */
	async read(token: InputToken, answers: Map<string, unknown>, write: AnswerWriter): Promise<InputToken | undefined> {
		let raw = "";
		let end = 0;
		for (const match of token.raw.matchAll(MARK)) {
			const inner = await this.read(this.marked[Number(match[1])].token, answers, write);
			const key = inner && reusedAnswerKey(inner, answers);
			if (!inner || key === undefined || isBlank(answers.get(key))) return undefined;
			raw += token.raw.slice(end, match.index);
			raw += protectUserText(await write(inner.raw, writesVaultPath("generic", raw)));
			end = match.index + match[0].length;
		}
		return reread(token, raw + token.raw.slice(end));
	}
}
