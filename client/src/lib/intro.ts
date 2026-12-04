/**
 * The opening film plays when the mobile app starts: once per launch (not on
 * every navigation inside the app), and never on the website unless asked for
 * with `?intro=1` (so it can be checked in a browser).
 */
export const INTRO_SESSION_KEY = "eliora:intro-played";

export function shouldPlayIntro(input: {
  native: boolean;
  search: string;
  playedThisLaunch: boolean;
  reducedMotion: boolean;
}): boolean {
  const forced = new URLSearchParams(input.search).get("intro") === "1";
  if (forced) return true;
  if (!input.native || input.playedThisLaunch || input.reducedMotion) return false;
  return true;
}
