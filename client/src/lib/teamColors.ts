// Team colours are stored as palette keys ("gold", "teal", …). Rendering the key
// directly as CSS gave browser named colours (CSS "gold" is #ffd700) that did not
// match the lobby; every screen now resolves keys through this one palette.
export const TEAM_SWATCHES: Record<string, string> = {
  gold: "#ffc24b",
  teal: "#2ad4a4",
  blue: "#5aa9ff",
  coral: "#ff6b81",
  purple: "#a58bff",
  green: "#6fdc7a",
  orange: "#ff9f43",
  pink: "#ff7ac6",
};

export function teamSwatch(color: string | null | undefined): string {
  if (!color) return TEAM_SWATCHES.gold;
  return TEAM_SWATCHES[color] ?? (/^#[0-9a-f]{3,8}$/i.test(color) ? color : TEAM_SWATCHES.gold);
}
