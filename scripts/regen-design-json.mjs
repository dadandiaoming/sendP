// One-shot regeneration of .impeccable/design.json derived data for the
// cable-loom world. Run from the project root: node scripts/regen-design-json.mjs
import fs from "node:fs";

const path = ".impeccable/design.json";
const d = JSON.parse(fs.readFileSync(path, "utf8"));

// sRGB -> OKLCH (standard OKLab pipeline).
function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function oklch(hex) {
  const h = hex.replace("#", "").slice(0, 6);
  const r = srgbToLinear(parseInt(h.slice(0, 2), 16));
  const g = srgbToLinear(parseInt(h.slice(2, 4), 16));
  const b = srgbToLinear(parseInt(h.slice(4, 6), 16));
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const C = Math.sqrt(A * A + B * B);
  let H = Math.atan2(B, A) * (180 / Math.PI);
  if (H < 0) H += 360;
  return { L, C, H };
}

// New light palette (from theme.css / DESIGN.md frontmatter).
const colors = {
  page: "#f1efe9", bg: "#fbfaf7", panel: "#f5f3ed", border: "#dbd6ca",
  ink: "#23201a", muted: "#6d6659", accent: "#2b5fd0", "accent-soft": "#e8eefb",
  "accent-hover": "#1f46a8", "button-ink": "#ffffff", online: "#1c8a5c",
  "tx-bg": "#e2f0e8", "rx-ink": "#a8601f", "rx-bg": "#f7ead9",
  danger: "#c33a41", "error-bg": "#fbe9ea", preview: "#f7f5f0",
  "byte-ink": "#4c5564", "byte-active": "#2b5fd0", "byte-highlight": "#e8eefb",
  "byte-border": "#92ace6", hover: "#ece8df", "nav-surface": "#f5f3ed",
  "nav-item-ink": "#5a5448", "nav-item-hover": "#ece8df",
  "nav-item-active": "#e8eefb", "nav-item-active-ink": "#1f46a8",
  "notice-border": "#c9a465", banner: "#eeeae1", "template-icon": "#e9e4d9",
  "system-bg": "#ece8df", "tone-24": "#ece8df", selection: "#e8eefb",
  "template-selected": "#e9f0fc", "row-hover": "#f0eee7", rail: "#f5f3ed",
  "rx-ink": "#a8601f", "banner-ink": "#5a5448", "empty-ink": "#6d6659",
  "tone-7": "#6d6659", "tone-8": "#6d6659", "tone-9": "#6d6659",
  "rail-ink": "#5a5448", "system-ink": "#6d6659", "tone-12": "#6d6659",
  "tone-14": "#8a8374", offline: "#8a8374",
};

let rampFixes = 0;
for (const [name, meta] of Object.entries(d.extensions.colorMeta)) {
  const hex = colors[name];
  if (!hex) continue;
  const { C, H } = oklch(hex);
  const stops = meta.tonalRamp.map((stop) => {
    const m = stop.match(/oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/);
    return m ? parseFloat(m[1]) : null;
  }).filter((v) => v !== null);
  if (!stops.length) continue;
  meta.tonalRamp = stops.map(
    (L) => `oklch(${L.toFixed(2)}% ${C.toFixed(5)} ${H.toFixed(2)})`,
  );
  rampFixes++;
}

// Fallback hex updates inside component preview CSS/HTML.
const oldToNew = {
  "#f3f5f8": "#f1efe9", "#ffffff": "#fbfaf7", "#f7f9fc": "#f5f3ed",
  "#d9e0ea": "#dbd6ca", "#182338": "#23201a", "#53647b": "#6d6659",
  "#225bd6": "#2b5fd0", "#eaf0ff": "#e8eefb", "#184bb8": "#1f46a8",
  "#147456": "#1c8a5c", "#e7f4ee": "#e2f0e8", "#906000": "#a8601f",
  "#fff4d6": "#f7ead9", "#ba303e": "#c33a41", "#fff0f1": "#fbe9ea",
  "#f8fafd": "#f7f5f0", "#354a68": "#4c5564", "#1945a1": "#1f46a8",
  "#e1eaff": "#e8eefb", "#91b1ef": "#92ace6", "#edf1f7": "#ece8df",
  "#f8fafc": "#f5f3ed", "#43536c": "#5a5448", "#e7efff": "#e8eefb",
};
let cssFixes = 0;
for (const comp of Object.values(d.components)) {
  if (typeof comp.css !== "string") continue;
  let css = comp.css;
  for (const [old, neu] of Object.entries(oldToNew)) {
    css = css.replaceAll(old, neu);
  }
  if (css !== comp.css) { comp.css = css; cssFixes++; }
}

d.narrative = {
  northStar: "The Signal Loom",
  overview:
    "The workbench is a cable loom. Warm cable-jacket surfaces (light) and charcoal sheath (dark) frame exact bytes; every field carries one saturated conductor color that traces from its table row through HEX byte cells, byte-distribution segment and inspector heading.",
  keyCharacteristics: [
    "Warm jacket light shell and charcoal dark shell; flat surfaces bounded by thin strokes.",
    "Saturated conductor identifiers: signal blue action/selection, copper RX/modified, instrument green running, fault red errors.",
    "Field identity is a deterministic conductor color from an eight-color wire palette.",
    "Terminal-block density; monospace only for bytes, values and measurement.",
  ],
  rules: [
    "The Conductor Identity Rule. A selected field's conductor color washes its row, tints its byte cells, fills its byte-distribution segment and dots the inspector heading; selection position stays signal blue.",
    "The Flat Work Surface Rule. Use borders and tonal differences for workspace regions; reserve the deep shadow for modal overlays.",
  ],
  dos: [
    "Preserve light/dark/system themes and theme-aware semantic tokens.",
    "Retain 36px single-line fields and centered packet table columns.",
    "Keep bytes and numeric values aligned; allow internal table scrolling.",
    "Keep a field's conductor color consistent wherever that field appears.",
  ],
  donts: [
    "Don't bring back green/teal navigation or primary actions.",
    "Don't duplicate SendP identity inside the project sidebar.",
    "Don't communicate runtime state using color alone.",
    "Don't add fragmentation effects or decorative elevation to working surfaces.",
    "Don't use one-sided color bars on rows or boxes; use full washes or leading labels.",
  ],
};

d.generatedAt = new Date().toISOString();
fs.writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
console.log(`ramps updated: ${rampFixes}, components css updated: ${cssFixes}`);
