# Safari touch check

Use this opt-in check when changing draggable row controls. It mounts QuickAdd's
`IconButton` in a `svelte-dnd-action` row with `baseDndOptions` and the built
stylesheet. The row, phone classes and plus icon stand in for Obsidian.

After `pnpm install --frozen-lockfile`, compile both fixtures offline for free.
This needs neither Limrun nor a plugin build.

```sh
pnpm run test:safari-touch --compile-only
```

For a live tap in iOS 26 Simulator Safari, install the Limrun CLI and sign in
with `lim login`. Run only on trusted code. This uses paid simulator time and
tunnels one ephemeral loopback port to serve the fixtures.

```sh
pnpm run build
pnpm run test:safari-touch
```

- **mutant FAIL (expected)** means removing `{@attach stopDragInit}` in memory let
  exactly one `touchstart` reach the draggable row.
- **original PASS** requires no leak and exactly one trusted click. Both cases
  require one trusted touch on the button and zero page errors.

The runner waits for a 402 × 714 portrait viewport, hit-tests the button
center and adds 62 points for Safari's top inset. If the simulator layout
changes, remeasure the viewport and inset before changing the calibration.
On exit it stops the tunnel, deletes the simulator and checks for absence or
termination by label. The sandbox also has a five-minute hard timeout.

This tests Safari event propagation. It does not exercise the Obsidian iOS
WKWebView, a vault, drag reordering or a physical iPhone.
