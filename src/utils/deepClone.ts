import { isPlainObject, isRecord } from "./isRecord";

/**
 * Copies settings: the plain objects, arrays and primitives JSON holds. It walks
 * them itself because structuredClone throws on a Svelte `$state` proxy and is
 * missing from Android WebViews older than Chrome 98.
 *
 * A user script can keep something else in its settings. A Date is copied, and
 * any other object becomes what it saves as (a moment, its ISO string), so the
 * copy never changes with the original.
 */
export function deepClone<T>(value: T): T {
	if (Array.isArray(value)) return value.map(deepClone) as T;
	if (value instanceof Date) return new Date(value) as T;
	if (!isRecord(value)) return value;
	if (!isPlainObject(value)) return savedForm(value) as T;
	// fromEntries defines each key, so a "__proto__" key stays data.
	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [key, deepClone(child)]),
	) as T;
}

/** What data.json holds for a value once it is saved and loaded again. */
export function savedForm(value: unknown): unknown {
	// Wrapped, since a toJSON that returns undefined leaves no JSON to parse.
	return (JSON.parse(JSON.stringify({ value })) as { value?: unknown }).value;
}
