import { moment } from "obsidian";
import { isPlainObject, isRecord } from "./isRecord";

/**
 * Copies settings: the plain objects, arrays and primitives JSON holds. It walks
 * them itself because structuredClone throws on a Svelte `$state` proxy and is
 * missing from Android WebViews older than Chrome 98.
 *
 * A user script can keep something else in its settings. A Date and a moment are
 * copied. An instance of any other class is shared, also with a duplicated macro,
 * because only that class could copy it: its fields can refer back to it, or hold
 * functions bound to it.
 */
export function deepClone<T>(value: T): T {
	if (Array.isArray(value)) return value.map(deepClone) as T;
	if (isPlainObject(value)) {
		// fromEntries defines each key, so a "__proto__" key stays data.
		return Object.fromEntries(
			Object.entries(value).map(([key, child]) => [key, deepClone(child)]),
		) as T;
	}
	if (value instanceof Date) return new Date(value) as T;
	if (isRecord(value) && moment.isMoment(value)) return value.clone() as T;
	return value;
}
