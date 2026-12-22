/** GitHub's code themes with their purple function names in the site's teal. */
const teal = { "#8250df": "#0f766e", "#d2a8ff": "#74d5c8" };

/** @type {import("astro-expressive-code").AstroExpressiveCodeOptions} */
export default {
	customizeTheme(theme) {
		for (const { settings } of theme.settings) {
			settings.foreground = teal[settings.foreground?.toLowerCase()] ?? settings.foreground;
		}
	},
};
