# SendP cable-loom redesign

Mode: Operate. Scope: existing Tauri web UI, project picker, configuration, console, packet/signal editors, history and encoding utilities.

THESIS: every signal is a color-coded conductor; the workbench is a loom where one signal can be traced from point table through packet bytes to the receiver. It refuses the grey-plus-one-accent tool template.
OWN-WORLD: a cable loom. Shell surfaces are the warm neutral of cable jacket (light) and charcoal sheath (dark). Conductor colors are a small set of saturated identifiers — signal blue for action and selection, copper amber for RX/modified values, instrument green for running flow, fault red for errors. Terminal-block density, monospace reserved for bytes, values and cable tags.
STORY: choose a project, configure its addresses and dynamic packet, run saved cases and read actual transmitted results. No new business claims or invented live measurements.
FIRST VIEWPORT: one global identity bar with flat region tabs, a project-first rail, and a work region. The packet byte preview and signal charts lead; a selected field's conductor color runs through its table row, byte cells, byte-distribution segment and inspector header.
FORM: conductor palette for field identity; warm-jacket light shell and charcoal dark shell; the conductor-trace signature move. Preserve all current flows, data, 36px controls and centered packet columns; smooth navigation stays, no fragmentation.
RISKS: at minimum desktop width, retain internal horizontal table scrolling. Conductor colors never carry runtime state alone; keep labels and icons alongside color.
UNRESOLVED: no new permanent user preference about the default theme or build path is stored; follow existing light/dark/system setting.
SEED: seed:ab9eb4de25ea78a8.
