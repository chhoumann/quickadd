import { log } from "src/logger/logManager";
import { isBlank } from "./answerMarks";
import type { FieldDependency, FieldRequirement } from "./fieldRequirements";

interface DependentFieldsHost {
	/** The form's fields. Each comes after the ones it depends on. */
	fields(): readonly FieldRequirement[];
	/** The answers so far, as the run will have them. */
	answers(): Map<string, unknown>;
	/** Shows what `field` offers with those answers, or that it waits for one. */
	show(field: FieldRequirement): void;
}

/** Keeps the fields that depend on other answers in step with those answers while the form is open. */
export class DependentFields {
	/** Each dependent field as the answers make it. One that waits for an answer is not here. */
	private readonly answered = new Map<string, FieldRequirement>();
	private readonly repeats = new Set<string>();
	/** What each was last read with, and gave. Reading one goes through every file in the vault, too slow for each key typed elsewhere. */
	private readonly lastReads = new Map<FieldDependency, { inputs: string; resolved: FieldRequirement | undefined }>();
	private refreshes = 0;
	private isShowing = false;
	/** Set while the fields may still offer something for earlier answers. */
	settling: Promise<void> | null = null;

	constructor(private readonly host: DependentFieldsHost) {}

	/** `field` as the answers make it, or undefined while it waits for one. */
	current(field: FieldRequirement): FieldRequirement | undefined {
		return field.dependsOn ? this.answered.get(field.id) : field;
	}

	/** Whether an earlier field asks for the same thing. The run asks once, so the form does too. */
	isRepeat(id: string): boolean {
		return this.repeats.has(id);
	}

	/** The first field that `field` needs an answer to. */
	waitsFor(field: FieldRequirement): FieldRequirement | undefined {
		const answers = this.host.answers();
		const missing = field.dependsOn?.ids.find((id) => isBlank(answers.get(this.answerKeyOf(id))));
		return this.host.fields().find(({ id }) => id === missing);
	}

	/** What the run stores the answer to the field `id` under. */
	private answerKeyOf(id: string): string {
		return this.answered.get(id)?.answerKey ?? id;
	}

	/** Reads every dependent field again. A newer refresh takes over from one that is under way. */
	refresh(): void {
		// Showing a field changes its answer, which the refresh that shows it takes into account.
		if (this.isShowing || !this.host.fields().some((field) => field.dependsOn)) return;
		const refresh = this.settle(++this.refreshes).finally(() => {
			if (this.settling === refresh) this.settling = null;
		});
		this.settling = refresh;
	}

	/** One pass in the form's order settles every chain, and always ends. */
	private async settle(refresh: number): Promise<void> {
		for (const field of this.host.fields()) {
			if (!field.dependsOn) continue;
			const resolved = await this.read(field, field.dependsOn);
			if (refresh !== this.refreshes) return;
			this.keep(field, resolved);
			this.isShowing = true;
			try {
				this.host.show(field);
			} finally {
				this.isShowing = false;
			}
		}
	}

	private async read(field: FieldRequirement, dependency: FieldDependency): Promise<FieldRequirement | undefined> {
		const answers = this.host.answers();
		const inputs = JSON.stringify(dependency.ids.map((id) => answers.get(this.answerKeyOf(id))));
		const last = this.lastReads.get(dependency);
		if (last?.inputs === inputs) return last.resolved;
		const resolved = await dependency.resolve(answers).catch((error: unknown) => {
			// The run reads the same placeholder after the form, and stops on what is wrong with it.
			log.logWarning(`Could not read the options of "${field.label}": ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		});
		this.lastReads.set(dependency, { inputs, resolved });
		return resolved;
	}

	private keep(field: FieldRequirement, resolved: FieldRequirement | undefined): void {
		this.repeats.delete(field.id);
		if (!resolved) {
			this.answered.delete(field.id);
			return;
		}
		// What the answers do not decide stays as the form has it.
		const { id, optional, group, pathContext } = field;
		this.answered.set(id, { ...resolved, id, optional, group, pathContext, answerKey: resolved.id });
		const fields = this.host.fields();
		const earlier = fields.slice(0, fields.indexOf(field)).map((other) => this.current(other));
		if (earlier.some((other) => (other?.answerKey ?? other?.id) === resolved.id)) this.repeats.add(id);
	}
}
