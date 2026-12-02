export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

/**
 * Starts the sign-in flow by routing to the in-app login screen. It stays a
 * function (not a link) so the existing call sites —
 * `onClick={() => startLogin()}` — keep working.
 */
export const startLogin = () => {
  window.location.href = "/login";
};
