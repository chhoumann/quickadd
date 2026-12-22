// Looks a book up on Open Library, lets you pick the right edition, and hands
// its details to the Template step that runs next. No API key needed.
// Docs: https://quickadd.obsidian.guide/docs/Examples/Macro_BookFinder
const OPEN_LIBRARY = "https://openlibrary.org";
const COVERS = "https://covers.openlibrary.org/b/id";
const FIELDS = "key,title,author_name,first_publish_year,number_of_pages_median,cover_i,subject";

module.exports = async function start(params) {
	const { quickAddApi, variables, obsidian } = params;

	const fail = (message) => {
		new obsidian.Notice(message, 8000);
		throw new Error(message);
	};
	const getJson = async (url) => {
		const response = await obsidian.requestUrl({ url, throw: false }).catch(() => null);
		if (response?.status !== 200) fail("Couldn't reach Open Library. Check your connection, or try again in a few minutes.");
		return response.json;
	};

	// Prefill the prompt from the clipboard when it looks like a title, not when it
	// holds something long or multi-line such as a pasted article or a package.
	const clipboard = String((await quickAddApi.utility.getClipboard().catch(() => "")) ?? "").trim();
	const prefill = clipboard.length <= 120 && !clipboard.includes("\n") ? clipboard : "";
	const query = await quickAddApi.inputPrompt("Find a book", "Title, author, or ISBN", prefill);
	if (!query?.trim()) fail("No title entered.");

	const results = await getJson(
		`${OPEN_LIBRARY}/search.json?q=${encodeURIComponent(query.trim())}&limit=8&fields=${FIELDS}`,
	);
	const books = results.docs ?? [];
	if (books.length === 0) fail(`No results found for: ${query}`);

	const book = await quickAddApi.suggester(
		(result) => `${result.title} ${authorsOf(result).join(", ")}`,
		books,
		"Pick the right one",
		false,
		{ renderItem: renderBook },
	);
	const details = await getJson(`${OPEN_LIBRARY}${book.key}.json`);

	// QuickAdd treats an undefined variable as "not answered yet" and would prompt
	// for it, so everything Open Library may leave out falls back to an empty value.
	Object.assign(variables, {
		title: book.title,
		authors: authorsOf(book),
		year: book.first_publish_year ?? "",
		pages: book.number_of_pages_median ?? "",
		categories: (book.subject ?? []).slice(0, 5),
		description: descriptionOf(details),
		Poster: book.cover_i ? `${COVERS}/${book.cover_i}-M.jpg` : "",
		fileName: book.title.replace(/[\\/:*?"<>|#^[\]]/g, "").trim(),
	});
};

function authorsOf(book) {
	return book.author_name ?? [];
}

// Open Library descriptions are a string or `{ value }`, often with source
// links after a dashed line.
function descriptionOf(details) {
	const text = details.description?.value ?? details.description ?? "";
	return text.split(/\r?\n-{3,}/)[0].trim();
}

function renderBook(book, el) {
	el.style.cssText = "display:flex;align-items:center;gap:12px";
	const cover = el.createDiv();
	cover.style.cssText =
		"flex:none;width:32px;height:48px;border-radius:3px;background:var(--background-modifier-border) center/cover";
	if (book.cover_i) cover.style.backgroundImage = `url(${COVERS}/${book.cover_i}-M.jpg)`;
	const text = el.createDiv();
	text.createDiv({ text: book.title });
	text.createEl("small", {
		text: [authorsOf(book).slice(0, 2).join(", "), book.first_publish_year].filter(Boolean).join(" · "),
	}).style.color = "var(--text-muted)";
}
