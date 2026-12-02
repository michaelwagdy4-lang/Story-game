export type EmailConfirmationCallback =
  | "none"
  | "confirmation"
  | "pkce"
  | "expired"
  | "error";
export type EmailConfirmationOutcome =
  | EmailConfirmationCallback
  | "confirmed"
  | "incomplete";

/** Build the callback for the current browser origin, whether local or production. */
export function getEmailConfirmationRedirect(origin: string): string {
  return new URL("/login", origin).toString();
}

/**
 * Classify the initial callback without retaining any query or fragment values.
 * Supabase's implicit flow returns session values in the fragment; PKCE returns
 * a code in the query. The installed client currently uses implicit flow, so a
 * PKCE code alone is never accepted as a successful confirmation.
 */
export function inspectEmailConfirmationCallback(
  url: string
): EmailConfirmationCallback {
  const parsed = new URL(url);
  const parameterSets = [
    parsed.searchParams,
    new URLSearchParams(
      parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash
    ),
  ];
  const readFirst = (key: string) =>
    parameterSets.map(params => params.get(key)).find(Boolean) ?? null;
  const errorCode = readFirst("error_code")?.toLowerCase();
  const error = readFirst("error");
  const description = readFirst("error_description") ?? "";
  const mentionsInvalidToken =
    /(?:otp|token|link)/i.test(description) &&
    /(?:expired|invalid|used)/i.test(description);

  if (errorCode === "otp_expired" || mentionsInvalidToken) return "expired";
  if (errorCode || error || description) return "error";

  const hasImplicitConfirmationMaterial = parameterSets.some(
    params =>
      params.has("access_token") ||
      params.has("refresh_token") ||
      params.get("type") === "signup" ||
      params.get("type") === "email"
  );

  if (hasImplicitConfirmationMaterial) return "confirmation";
  return parameterSets.some(params => params.has("code")) ? "pkce" : "none";
}

/** Resolve a callback candidate only after Supabase has initialized its session. */
export function resolveEmailConfirmationCallback(
  callback: EmailConfirmationCallback,
  hasSession: boolean
): EmailConfirmationOutcome {
  if (callback === "pkce") return "incomplete";
  if (callback !== "confirmation") return callback;
  return hasSession ? "confirmed" : "incomplete";
}
