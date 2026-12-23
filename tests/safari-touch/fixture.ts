import { mount, tick } from "svelte";
import { dndzone } from "svelte-dnd-action";
import IconButton from "../../src/gui/components/IconButton.svelte";
import { baseDndOptions } from "../../src/gui/shared/dndReorder";

const zone = document.getElementById("zone")!;
const row = document.getElementById("row")!;
const counts = { touches: 0, leaked: 0, clicks: 0, trustedClicks: 0, errors: 0 };

function report(stage: string, data: object) {
	return fetch(`${location.pathname}/${stage}`, {
		method: "POST",
		body: JSON.stringify(data),
	});
}

window.addEventListener("error", () => counts.errors++);
window.addEventListener("unhandledrejection", () => counts.errors++);
row.addEventListener("touchstart", () => counts.leaked++);
const options = baseDndOptions({
	items: [{ id: "1", name: "Test choice" }],
	dragDisabled: false,
});
dndzone(zone, options);
mount(IconButton, {
	target: row,
	props: {
		iconId: "plus",
		label: "Add choice",
		onclick(event: MouseEvent) {
			counts.clicks++;
			if (event.isTrusted) counts.trustedClicks++;
		},
	},
});

const button = row.querySelector("button")!;
document.addEventListener("touchstart", (event) => {
	if (event.isTrusted && event.target instanceof Node && button.contains(event.target)) {
		counts.touches++;
	}
}, true);

document.addEventListener("touchend", () => {
	// Allow both the drag library's replay and WebKit's compatibility click.
	setTimeout(() => report("result", counts), 600);
}, { capture: true, once: true });

function waitForViewport() {
	// Safari briefly reports the full screen while switching tabs.
	const { width, height } = window.visualViewport!;
	if (width !== 402 || height !== 714) {
		requestAnimationFrame(waitForViewport);
		return;
	}
	const rect = button.getBoundingClientRect();
	const x = Math.round(rect.left + rect.width / 2);
	const y = Math.round(rect.top + rect.height / 2);
	void report("ready", {
		width, height, x, y,
		hit: button.contains(document.elementFromPoint(x, y)),
		touchPoints: navigator.maxTouchPoints,
		userAgent: navigator.userAgent,
	});
}

void tick().then(() => requestAnimationFrame(waitForViewport));
