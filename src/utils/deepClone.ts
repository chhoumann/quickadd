import { isPlainObject } from "./isRecord";

/**
 * Copies settings: the plain objects, arrays and primitives JSON holds. It walks
 * them itself because structuredClone throws on a Svelte `$state` proxy and is
 * missing from Android WebViews older than Chrome 98.
 *
 * A user script can default a setting to something else. A Date is copied, and
 * any other object is kept whole, so saving gives what JSON makes of it (a moment
 * becomes its ISO string).
 */
export function deepClone<T>(value: T): T {
	if (Array.isArray(value)) return value.map(deepClone) as T;
	if (value instanceof Date) return new Date(value) as T;
	if (!isPlainObject(value)) return value;
	// fromEntries defines each key, so a "__proto__" key stays data.
	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [key, deepClone(child)]),
	) as T;
}
