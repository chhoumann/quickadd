/** Any non-null object, arrays included: a value whose properties can be read. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

/** A non-null, non-array object. */
export function isObjectRecord(value: unknown): value is Record<string, unknown> {
	return isRecord(value) && !Array.isArray(value);
}

/**
 * An object literal, or one parsed from JSON: not an array, a Date or any other
 * class's instance. Svelte's `$state` proxy of a plain object is one.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const prototype: unknown = Object.getPrototypeOf(value);
	// Compared by shape, since a popout window has its own Object.prototype.
	return prototype === null || Object.getPrototypeOf(prototype) === null;
}
