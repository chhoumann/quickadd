<script lang="ts">
    import ObsidianIcon from "./ObsidianIcon.svelte";
    import { stopDragInit } from "../shared/stopDragInit";
    import { toggleClasses } from "../shared/toggleClasses";

    // Shared accessible icon button: a real <button>, so it is keyboard operable
    // (Enter + Space) and focusable. Visuals come from the global .qa-icon-button
    // class in styles.css (global so a scoped <style> can't drift or trip
    // svelte/valid-compile's css_unused_selector).
    let {
        iconId,
        label,
        onclick,
        size = 16,
        ariaPressed,
        ariaHasPopup,
        extraClass = "",
        title,
        disabled = false,
    }: {
        iconId: string;
        /** Accessible name — required so every icon-only button is labelled. */
        label: string;
        onclick?: (event: MouseEvent) => void;
        size?: number;
        /** Set for toggle buttons; the pressed STATE (not the label) conveys on/off. */
        ariaPressed?: boolean;
        ariaHasPopup?: "menu" | "dialog" | "true";
        /** Extra classes (e.g. "clickable" retained for existing test selectors). */
        extraClass?: string;
        title?: string;
        disabled?: boolean;
    } = $props();

    const classes = toggleClasses(() => ({ "is-pressed": ariaPressed === true }));
</script>

<button
    type="button"
    class={["qa-icon-button", extraClass, classes.initial]}
    aria-label={label}
    aria-pressed={ariaPressed}
    aria-haspopup={ariaHasPopup}
    {title}
    {disabled}
    onclick={onclick}
    {@attach classes.attach}
    {@attach stopDragInit}
>
    <ObsidianIcon {iconId} {size} />
</button>
