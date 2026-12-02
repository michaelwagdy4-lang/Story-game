// Cloudflare Pages Function: same-origin proxy for the StoryQuest API.
//
// The SPA always calls /api/trpc and /api/health on its own origin, so the
// Express/tRPC API can live on any Node host while cookies stay first-party.
// Prefers API_ORIGIN (Pages project variable), e.g. https://api.example.com.
// The public Worker fallback keeps the connected production Pages project
// usable when a Pages deployment was created before its environment variable
// was propagated. Replace the fallback if the Worker or Pages project is
// renamed; API_ORIGIN still wins whenever it is available.

type PagesContext = {
  request: Request;
  env: { API_ORIGIN?: string };
};

const DEFAULT_API_ORIGIN = "https://storyquest.michaelwagdy4.workers.dev";
const PAGES_HOST_SUFFIX = "story-game-ck6.pages.dev";

function resolveApiOrigin(context: PagesContext): string {
  const configured = context.env.API_ORIGIN?.trim();
  if (configured) return configured;

  const hostname = new URL(context.request.url).hostname;
  if (hostname === PAGES_HOST_SUFFIX || hostname.endsWith(`.${PAGES_HOST_SUFFIX}`)) {
    return DEFAULT_API_ORIGIN;
  }
  return "";
}

const SECURITY_HEADERS: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
};

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const origin = resolveApiOrigin(context);
  if (!origin) {
    return new Response(
      JSON.stringify({ error: "API_ORIGIN is not configured for this Pages project" }),
      { status: 503, headers: { "content-type": "application/json", ...SECURITY_HEADERS } }
    );
  }

  const incoming = new URL(context.request.url);
  const target = new URL(incoming.pathname + incoming.search, origin);

  const proxied = new Request(target, context.request);
  proxied.headers.set("x-forwarded-host", incoming.host);
  proxied.headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));

  const response = await fetch(proxied);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  headers.set("cache-control", "no-store");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
