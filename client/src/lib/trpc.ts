import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "../../../worker/router";

// The worker is now the API of record. Keeping the procedure names and payload
// shapes identical means every existing screen compiles and behaves as before.
export const trpc = createTRPCReact<AppRouter>();
