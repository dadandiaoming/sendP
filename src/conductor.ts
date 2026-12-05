// Cable-loom conductor identity: each field resolves to one wire color,
// so a selected field's color traces through its table row, byte cells,
// byte-distribution segment and inspector heading.
export const CONDUCTOR_PALETTE = [
  "#2b6ce0", // signal blue
  "#c0652a", // copper
  "#1d9a6a", // instrument green
  "#7b5fd6", // violet
  "#148f9c", // teal
  "#d14a78", // rose
  "#d99a1e", // amber
  "#5b78a8", // steel
] as const;

export function conductorColor(id: string | null | undefined): string {
  if (!id) return CONDUCTOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % CONDUCTOR_PALETTE.length;
  return CONDUCTOR_PALETTE[index];
}

// A translucent wash of the same conductor, for soft highlights that stay
// legible in both light and dark themes without depending on color-mix.
export function conductorTint(color: string, alpha = 0.14): string {
  const hex = color.replace("#", "");
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
