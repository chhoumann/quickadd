import type { moment } from "obsidian";

type Moment = ReturnType<typeof moment.unix>;

/**
 * The zone a `|tz:` option renders a date in. A fixed zone has one offset; an
 * IANA zone's offset is looked up per instant through `Intl`, so daylight
 * saving time is right without bundling a time zone database.
 */
export type TimeZone =
	| { kind: "fixed"; offsetMinutes: number; label: string }
	| { kind: "iana"; name: string };

const MINUTE_MS = 60_000;
// ±hh, ±hhmm or ±hh:mm, as ISO 8601 and RFC 3339 write an offset.
const OFFSET_REGEX = /^([+-])(\d{2})(?::?(\d{2}))?$/;
// POSIX zones like Etc/GMT+5 carry an inverted sign: Etc/GMT+5 is UTC-05:00.
const ETC_GMT_OFFSET_REGEX = /^etc\/gmt([+-])(\d{1,2})$/i;

function unknownTimeZone(raw: string): Error {
	return new Error(
		`Unknown time zone "${raw}". Use UTC, an offset like -05:00, or an IANA zone like America/New_York.`,
	);
}

function formatOffset(offsetMinutes: number): string {
	const sign = offsetMinutes < 0 ? "-" : "+";
	const total = Math.abs(offsetMinutes);
	const hours = String(Math.floor(total / 60)).padStart(2, "0");
	const minutes = String(total % 60).padStart(2, "0");
	return `${sign}${hours}:${minutes}`;
}

/** `UTC-05:00`: how a zone's offset is shown to the user. */
export function formatUtcOffset(offsetMinutes: number): string {
	return `UTC${formatOffset(offsetMinutes)}`;
}

// One formatter per zone: building one costs about 0.1 ms, and the `|tz:`
// autocomplete reads the offset of every zone on each keystroke. Bounded by
// the platform's zone list.
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function offsetFormatter(name: string): Intl.DateTimeFormat {
	let formatter = offsetFormatters.get(name);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: name,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		offsetFormatters.set(name, formatter);
	}
	return formatter;
}

/**
 * Parses a `|tz:` value. Accepts UTC/GMT/Z, a numeric offset, or an IANA
 * `Area/Location` name, and throws on anything else so a typo never silently
 * renders local time.
 */
export function parseTimeZone(raw: string): TimeZone {
	const value = raw.trim();
	if (/^(?:utc|gmt|z)$/i.test(value)) {
		return { kind: "fixed", offsetMinutes: 0, label: "UTC" };
	}

	const offset = OFFSET_REGEX.exec(value);
	if (offset) {
		const hours = Number(offset[2]);
		const minutes = Number(offset[3] ?? 0);
		if (hours > 23 || minutes > 59) throw unknownTimeZone(value);
		const offsetMinutes = (offset[1] === "-" ? -1 : 1) * (hours * 60 + minutes);
		return { kind: "fixed", offsetMinutes, label: formatUtcOffset(offsetMinutes) };
	}

	const etcGmt = ETC_GMT_OFFSET_REGEX.exec(value);
	if (etcGmt) {
		const meant = `${etcGmt[1] === "+" ? "-" : "+"}${etcGmt[2]?.padStart(2, "0")}:00`;
		throw new Error(
			`Time zone "${value}" has an inverted sign: it means ${meant}. Write |tz:${meant} instead.`,
		);
	}

	// Abbreviations like EST or CET are rejected even though Intl knows some of
	// them: EST is a fixed -05:00 with no daylight saving time, which is not
	// what someone on the US east coast means.
	if (!value.includes("/")) throw unknownTimeZone(value);
	try {
		const name = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
		return { kind: "iana", name };
	} catch {
		throw unknownTimeZone(value);
	}
}

/** Minutes east of UTC in `zone` at the instant `ms`. */
export function offsetAt(zone: TimeZone, ms: number): number {
	if (zone.kind === "fixed") return zone.offsetMinutes;
	const parts: Record<string, number> = {};
	for (const part of offsetFormatter(zone.name).formatToParts(new Date(ms))) {
		parts[part.type] = Number(part.value);
	}
	const wallClock = Date.UTC(
		parts.year ?? 0,
		(parts.month ?? 1) - 1,
		parts.day ?? 1,
		parts.hour ?? 0,
		parts.minute ?? 0,
		parts.second ?? 0,
	);
	return Math.round((wallClock - Math.floor(ms / 1000) * 1000) / MINUTE_MS);
}

/**
 * Sets `m`'s offset in minutes. Moment reads a bare number under 16 as hours,
 * so those small offsets go in as a "+00:15" string. Every other offset goes in
 * as a number: Moment 2.31 silently ignores an offset string outside
 * -12:00..+14:00, such as "+23:59".
 */
function setOffset(m: Moment, offsetMinutes: number): Moment {
	return m.utcOffset(Math.abs(offsetMinutes) < 16 ? formatOffset(offsetMinutes) : offsetMinutes);
}

/** The same instant, on `zone`'s clock. Mutates and returns `m`. */
export function toTimeZone(m: Moment, zone: TimeZone): Moment {
	return setOffset(m, offsetAt(zone, m.valueOf()));
}

function zoneNames(zone: TimeZone, instant: Date, locale: string): { abbr: string; name: string } {
	if (zone.kind === "fixed") return { abbr: zone.label, name: zone.label };
	const nameOf = (style: "short" | "long") => {
		const options = { timeZone: zone.name, timeZoneName: style } as const;
		let formatter: Intl.DateTimeFormat;
		try {
			formatter = new Intl.DateTimeFormat(locale, options);
		} catch (error) {
			// Moment's locale ids are not all BCP 47 tags.
			if (!(error instanceof RangeError)) throw error;
			formatter = new Intl.DateTimeFormat("en-US", options);
		}
		return formatter.formatToParts(instant).find((part) => part.type === "timeZoneName")?.value ?? "";
	};
	return { abbr: nameOf("short"), name: nameOf("long") };
}

/**
 * Finishes a moment that day offsets and snaps moved on `zone`'s clock. Those
 * keep the wall clock but not the zone's offset, which can change across a
 * daylight saving switch, so this finds the zone's instant for that wall clock.
 * A wall time the switch skips moves forward past the gap, as moment-timezone
 * does. The `z`/`zz` format tokens then print the zone's name: plain Moment
 * prints "UTC" for every offset.
 */
export function settleInTimeZone(m: Moment, zone: TimeZone): Moment {
	const wallClock = m.valueOf() + m.utcOffset() * MINUTE_MS;
	const first = offsetAt(zone, m.valueOf());
	const second = offsetAt(zone, wallClock - first * MINUTE_MS);
	// Two different answers mean the wall time falls in a gap. The offset from
	// before the switch puts the instant just after it.
	const instant = wallClock - (first === second ? first : Math.min(first, second)) * MINUTE_MS;
	const settled = setOffset(window.moment(instant).locale(m.locale()), offsetAt(zone, instant));
	const { abbr, name } = zoneNames(zone, settled.toDate(), settled.locale());
	settled.zoneAbbr = () => abbr;
	settled.zoneName = () => name;
	return settled;
}
