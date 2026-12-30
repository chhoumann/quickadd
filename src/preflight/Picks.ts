export interface Pick {
	value: string;
	label: string;
	/** The user's own value, not one the field offered. */
	isCustom?: boolean;
}

/**
 * What the user picked in a field, also while the field offers something else.
 * This is the one rule for every picker that depends on other answers: a pick
 * shows while the field offers it, a value of the user's own while the field
 * takes those, and either is back when that is true again.
 */
export class Picks<T extends Pick> {
	private readonly chosen = new Map<string, T>();
	private offered: ReadonlySet<string> = new Set();
	private takesCustom = true;

	constructor(private readonly isMulti: boolean) {}

	offer(values: Iterable<string>, takesCustom: boolean): void {
		this.offered = new Set(values);
		this.takesCustom = takesCustom;
	}

	/** The picks that count now. A field that takes one pick has the latest of them. */
	get current(): T[] {
		const available = [...this.chosen.values()].filter((pick) => this.isAvailable(pick));
		return this.isMulti ? available : available.slice(-1);
	}

	choose(pick: T): void {
		if (!this.isMulti) this.forget();
		this.chosen.delete(pick.value);
		this.chosen.set(pick.value, pick);
	}

	remove(pick: T): void {
		if (this.isMulti) this.chosen.delete(pick.value);
		else this.forget();
	}

	/** Drops what a field that takes one pick could show now, so no older pick takes the place of this one. */
	private forget(): void {
		for (const pick of this.chosen.values()) if (this.isAvailable(pick)) this.chosen.delete(pick.value);
	}

	private isAvailable({ value, isCustom }: T): boolean {
		return isCustom ? this.takesCustom : this.offered.has(value);
	}
}
