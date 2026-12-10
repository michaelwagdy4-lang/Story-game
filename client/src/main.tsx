import { trpc } from "@/lib/trpc";
import { currentAccessToken, primeAuth } from "@/lib/supabase";
import { UNAUTHED_ERR_MSG } from "@shared/const";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { deviceId } from "./lib/deviceId";
import { knownLayoutsHeader } from "./lib/puzzleLayouts";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { installStaleChunkRecovery } from "./lib/chunkReload";
import { startLogin } from "./const";
import "./index.css";
import "./styles/eliora.css";
import "./styles/desktop.css";
import "./styles/cards.css";
import "./styles/dashboard.css";

installStaleChunkRecovery();

const queryClient = new QueryClient();

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;

  if (!isUnauthorized) return;

  startLogin();
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        // Supabase access token, read from the session primed at startup and
        // refreshed on every auth state change (see lib/supabase.ts).
        const token = currentAccessToken();
        const known = knownLayoutsHeader();
        const device: Record<string, string> = known
          ? { "x-sq-device": deviceId(), "x-sq-known-pieces": known }
          : { "x-sq-device": deviceId() };
        return token ? { ...device, Authorization: `Bearer ${token}` } : device;
      },
      fetch(input, init) {
        return globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
        });
      },
    }),
  ],
});

// Prime the Supabase session before the first query, so authenticated screens
// do not flicker through a guest state on reload.
primeAuth()
  .catch(() => {
    // Stale or invalid confirmation callbacks must not prevent the login screen
    // from rendering; Login classifies the callback and offers a resend action.
  })
  .finally(() => {
    createRoot(document.getElementById("root")!).render(
      <trpc.Provider client={trpcClient} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </trpc.Provider>
    );
  });
