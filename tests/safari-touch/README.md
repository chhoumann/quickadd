# Safari touch check

Use this opt-in check when changing draggable row controls. It mounts QuickAdd's
`IconButton` in a `svelte-dnd-action` row with `baseDndOptions` and the built
stylesheet. The row, phone classes and plus icon stand in for Obsidian.

After `pnpm install --frozen-lockfile`, compile both fixtures offline.

```sh
pnpm run test:safari-touch:compile
```

For a live tap in local iOS Simulator Safari, run the gate on the Mac. It builds
a temporary XCTest UI project, starts two isolated fixtures on loopback, and
drives Safari through the simulator test runner with an accessibility button
tap. No Simulator.app window,
focus change, sound, paid device or installed app is used.

```sh
fleet-browser-lock --slots 1 --lock-dir "$HOME/.cache/fleet-apple-build" -- \
  sh -c 'pnpm run build && pnpm run test:safari-touch'
```

- **mutant FAIL (expected)** means removing `{@attach stopDragInit}` in memory let
  exactly one `touchstart` reach the draggable row.
- **original PASS** requires no leak and exactly one trusted click. Both cases
  require one trusted touch on the button and zero page errors.

The runner waits for a 402 × 714 portrait viewport and verifies the button
center hit test reported by the page. If the simulator layout changes, update
the expected viewport and verify the hit target before changing the check. On
exit it removes the temporary project and derived data.

This tests Safari event propagation. It does not exercise the Obsidian iOS
WKWebView, a vault, drag reordering or a physical iPhone.
