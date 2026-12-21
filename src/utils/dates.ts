import { applyDateSnap, type DateSnap } from "./dateModifiers";
import { settleInTimeZone, type TimeZone, toTimeZone } from "./timeZone";

interface GetDateInput {
	format?: string;
	offset?: number;
	snap?: DateSnap;
	/** Calendar-day origin. Time-of-day comes from `now` unless a snap moves it. */
	origin?: Date;
	now?: Date;
	/**
	 * Shows the instant on this zone's clock. The day offset and snap then
	 * count days and periods in that zone.
	 */
	timeZone?: TimeZone;
}

function wallClock(now?: Date) {
	return now === undefined ? window.moment() : window.moment(now);
}

function instantForDate(input?: GetDateInput) {
	const wall = wallClock(input?.now);
	if (!input?.origin) return wall;

	return window
		.moment(input.origin)
		.hour(wall.hour())
		.minute(wall.minute())
		.second(wall.second())
		.millisecond(wall.millisecond());
}

export function getDate(input?: GetDateInput) {
	let duration;

	if (
		input?.offset !== null &&
		input?.offset !== undefined &&
		typeof input.offset === "number"
	) {
		duration = window.moment.duration(input.offset, "days");
	}

	const zone = input?.timeZone;
	const instant = instantForDate(input);
	let moment = applyDateSnap((zone ? toTimeZone(instant, zone) : instant).add(duration), input?.snap);
	if (zone) moment = settleInTimeZone(moment, zone);

	return moment.format(input?.format ?? "YYYY-MM-DD");
}
