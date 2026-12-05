---
name: SendP
description: "A signal loom: every field is a color-coded conductor you can trace from the point table through the packet bytes to the receiver."
colors:
  page: "#f1efe9"
  bg: "#fbfaf7"
  panel: "#f5f3ed"
  border: "#dbd6ca"
  ink: "#23201a"
  muted: "#6d6659"
  accent: "#2b5fd0"
  accent-soft: "#e8eefb"
  accent-hover: "#1f46a8"
  button-ink: "#ffffff"
  online: "#1c8a5c"
  tx-bg: "#e2f0e8"
  rx-ink: "#a8601f"
  rx-bg: "#f7ead9"
  danger: "#c33a41"
  error-bg: "#fbe9ea"
  preview: "#f7f5f0"
  byte-ink: "#4c5564"
  byte-active: "#2b5fd0"
  byte-highlight: "#e8eefb"
  byte-border: "#92ace6"
  hover: "#ece8df"
  nav-surface: "#f5f3ed"
  nav-item-ink: "#5a5448"
  nav-item-hover: "#ece8df"
  nav-item-active: "#e8eefb"
  nav-item-active-ink: "#1f46a8"
  focus-ring: "#2b5fd02e"
  page-dark: "#12110e"
  bg-dark: "#1a1814"
  panel-dark: "#211f1a"
  border-dark: "#34312a"
  ink-dark: "#ece7dc"
  muted-dark: "#a49c8c"
  accent-dark: "#7ba3f2"
  accent-soft-dark: "#22314f"
  accent-hover-dark: "#a5c2f8"
  button-ink-dark: "#12110e"
  online-dark: "#5ed0a0"
  tx-bg-dark: "#1d3329"
  rx-ink-dark: "#e5a55e"
  rx-bg-dark: "#3a2d1d"
  danger-dark: "#f0878e"
  error-bg-dark: "#3a2226"
  preview-dark: "#161511"
  byte-ink-dark: "#c3c8d2"
  byte-active-dark: "#a5c2f8"
  byte-highlight-dark: "#22314f"
  byte-border-dark: "#4c6aa8"
  hover-dark: "#26231d"
  nav-surface-dark: "#171611"
  nav-item-ink-dark: "#b8b1a3"
  nav-item-hover-dark: "#26231d"
  nav-item-active-dark: "#22314f"
  nav-item-active-ink-dark: "#c3d4fb"
  focus-ring-dark: "#7ba3f240"
  danger-ink: "#ffffff"
  danger-ink-dark: "#2a1416"
typography:
  caption:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "10px"
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "11px"
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "12px"
    lineHeight: 1.8
  emphasis:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "13px"
  panel-title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "14px"
    fontWeight: 600
  identity:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "18px"
    fontWeight: 700
    letterSpacing: "-0.4px"
  page-title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "23px"
    fontWeight: 650
    letterSpacing: "-0.4px"
  metric:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
    fontSize: "26px"
    fontWeight: 600
    letterSpacing: "-0.4px"
  mono:
    fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace'
    fontSize: "12px"
rounded:
  byte: "3px"
  tag: "4px"
  control: "5px"
  button: "6px"
  project: "8px"
  panel: "12px"
spacing:
  byte: "3px"
  tight: "4px"
  inline: "8px"
  control-inline: "10px"
  form: "12px"
  region: "16px"
  section: "24px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.button-ink}"
    rounded: "{rounded.button}"
    padding: "6px 11px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "6px 11px"
    height: "32px"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.danger-ink}"
    rounded: "{rounded.button}"
    padding: "6px 11px"
    height: "32px"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "36px"
    typography: "{typography.body}"
  nav-item:
    backgroundColor: "{colors.nav-item-active}"
    textColor: "{colors.nav-item-active-ink}"
    rounded: "{rounded.button}"
    padding: "10px 13px"
    height: "42px"
  chip:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    rounded: "{rounded.tag}"
    padding: "3px 5px"
  panel:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
  hex-byte:
    backgroundColor: "{colors.byte-highlight}"
    textColor: "{colors.byte-active}"
    rounded: "{rounded.byte}"
    padding: "2px 3px"
    size: "25px"
---

# Design System: SendP

## Overview

**Creative North Star: "The Signal Loom"（信号织机）**

The workbench is a cable loom. Every field in a packet is a color-coded conductor; shell surfaces are the warm neutral of cable jacket (light) and charcoal sheath (dark). Selecting a field lights its conductor color through every place it appears — table row, HEX byte cells, byte-distribution segment, inspector heading — so a signal's path through the packet reads at a glance.

This world replaced the earlier "Packet Engineering Workbench" signal-blue-only identity in this implementation. Warm jacket neutrals distinguish SendP from the generic cool-slate tool look; conductor colors give fields identity, not decoration.

**Key Characteristics:**

- Warm jacket light shell and charcoal dark shell; borders carry regions, surfaces stay flat.
- A small set of saturated conductor identifiers: signal blue for action and selection, copper amber for RX/modified, instrument green for running flow, fault red for errors.
- Field identity is a conductor color, resolved deterministically from the field id across an eight-color wire palette.
- Terminal-block density: compact rows, aligned numeric columns, monospace only for bytes, values and measurement.

## Colors

The frontmatter records the shared source palette: unsuffixed colors are light mode; `-dark` entries are their dark-mode counterparts. Runtime CSS keeps the same custom-property names and switches their values through `data-theme`.

### Shell (cable jacket)

Warm Jacket (`page`, `panel`) surrounds Warm Work Surface (`bg`). Jacket Ink (`ink`), Warm Caption (`muted`) and Warm Divider (`border`) maintain hierarchy. Dark mode becomes Charcoal Sheath with warm paper text. Navigation tokens mirror the shell.

### Conductors

Signal Blue (`accent`) marks primary actions, active tabs and selection position. Copper (`rx-ink`, `rx-bg`) carries RX and modified values. Instrument Green (`online`, `tx-bg`) carries running/completed. Fault Red (`danger`, `error-bg`) carries failure. These are semantic roles, never additional decoration.

**The Conductor Identity Rule.** A selected field's conductor color (from the eight-color wire palette in `src/conductor.ts`) is applied as a wash on its table row, tint on its HEX byte cells, fill on its byte-distribution segment, and a dot on the inspector heading. Selection position stays signal blue.

### Field identity palette (src/conductor.ts)

`#2b6ce0` signal blue · `#c0652a` copper · `#1d9a6a` instrument green · `#7b5fd6` violet · `#148f9c` teal · `#d14a78` rose · `#d99a1e` amber · `#5b78a8` steel. Field ids hash deterministically onto this palette; the same field keeps its color everywhere.

## Typography

Native system sans stack including PingFang SC and Microsoft YaHei. Ramp: 10 caption · 11 label · 12 body · 13 emphasis · 14 panel title · 18 workspace identity · 23 page title · 26 metric. The shared SFMono/Consolas/Liberation Mono stack is reserved for bytes, values, code and measurement labels; tabular numerals everywhere numbers align.

## Layout

Desktop shell: sticky global bar (64px) above a project-first sidebar (248px at ≥961px, 224px below) and a flexible work region. One SendP identity lives in the bar; configuration and console switch through flat underlined tabs. Content gutters 30px (45px at 1600px). The packet workbench pairs a flexible table with an inspector (282px; 250px at 1200px; stacks below 960px). Desktop minimum is 900×680. Tables scroll within their regions; packet columns stay centered with 40px rows.

## Elevation & Depth

Flat work surfaces bounded by thin strokes and tonal differences; the deep shadow is reserved for modal overlays. Input focus adds a three-pixel blue ring. Project card hover lifts two pixels on fine pointers only, removed under reduced motion.

**The Flat Work Surface Rule.** Use borders and tonal differences for workspace regions; reserve the deep shadow for modal overlays.

## Shapes

Compact rectilinear controls: bytes 3px, tags 4px, fields 5px, buttons 6px, project selector 8px, panels 12px. Region tabs stay square with an accent underline. Status dots are circular and accompany a label.

## Components

- **Buttons:** compact bordered secondary, filled signal-blue primary, dedicated red destructive. Theme-aware action ink. Disabled opacity 0.45; press feedback is a one-pixel translate, removed for reduced motion.
- **Inputs:** shared 36px single-line height, 10px inline padding, 12px font. Focus changes border color and adds the semantic focus ring. Selects use a CSS chevron.
- **Navigation:** project selector first; sidebar items use tonal selection. Region tabs underline with accent.
- **Conductor tracing (signature):** selecting a field sets `--conductor` / `--conductor-wash` on its row, HEX byte cells and inspector heading; the byte-distribution chart fills each segment with its field's conductor color.
- **Tags:** muted labels use panel fill and divider stroke; runtime chips pair a dot with semantic color.
- **Panels:** bordered work surfaces with quiet panel-colored headings, no ambient shadow; tables and previews scroll internally.
- **HEX inspection:** byte cells keep monospace alignment; selected bytes take the conductor wash, conductor ink and conductor border together.

## Do's and Don'ts

### Do:

- **Do** preserve light/dark/system themes and theme-aware semantic tokens.
- **Do** retain 36px single-line fields and centered packet table columns.
- **Do** keep bytes and numeric values aligned and allow internal table scrolling.
- **Do** keep a field's conductor color consistent wherever that field appears.

### Don't:

- **Don't** bring back green/teal navigation or primary actions.
- **Don't** duplicate SendP identity inside the project sidebar.
- **Don't** communicate runtime state using color alone.
- **Don't** add fragmentation effects or decorative elevation to working surfaces.
- **Don't** use one-sided color bars (left-edge stripes) on rows or boxes; use full washes or leading labels.
