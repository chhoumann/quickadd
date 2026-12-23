/** A token pattern that finds every token in any case, for one scan of one text. */
export function everyToken(pattern: RegExp): RegExp {
	return new RegExp(pattern.source, "gi");
}

/** Every match of a token pattern in `input`, left to right. */
export function tokensIn(input: string, pattern: RegExp): RegExpExecArray[] {
	return [...input.matchAll(everyToken(pattern))];
}

/** What takes the place of a token, or of the token `withQuotes` right around it. */
export type TokenReplacement = string | { withQuotes: string };

/**
 * `input` with each match of a token pattern replaced, in one scan from left to
 * right: what `String.replace` does, for a replacement that has to be waited
 * for. A replacement is never scanned itself, so an answer that holds the same
 * token stays text instead of looping. `before` is the output up to the match.
 */
export async function replaceTokens(
	input: string,
	pattern: RegExp,
	replace: (match: RegExpExecArray, before: string) => TokenReplacement | Promise<TokenReplacement>,
): Promise<string> {
	let output = "";
	let end = 0;
	for (const match of tokensIn(input, pattern)) {
		output += input.slice(end, match.index);
		end = match.index + match[0].length;
		const replacement = await replace(match, output);
		if (typeof replacement === "string") {
			output += replacement;
		} else {
			output = output.slice(0, -1) + replacement.withQuotes;
			end += 1;
		}
	}
	return output + input.slice(end);
}
