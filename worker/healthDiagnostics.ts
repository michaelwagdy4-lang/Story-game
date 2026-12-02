export type HealthFailureCategory =
  | "postgrest-response"
  | "network/fetch-exception"
  | "unexpected-application/configuration";

const HEALTH_CATEGORIES = new Set<HealthFailureCategory>([
  "postgrest-response",
  "network/fetch-exception",
  "unexpected-application/configuration",
]);

const taggedFetchFailures = new WeakSet<object>();
const healthFailures = new WeakSet<object>();

export type HealthQueryResult = {
  data: unknown;
  error: unknown;
};

export type HealthProbe = () => PromiseLike<HealthQueryResult>;

export type HealthFailure = {
  category: HealthFailureCategory;
  error: unknown;
};

export type HealthDiagnostic = {
  category: HealthFailureCategory;
  status?: number;
  code?: string;
  durationMs: number;
};

/** The only function allowed to register an actual fetch failure. */
export const fetchWithFailureTag: typeof fetch = async (input, init) => {
  try {
    return await fetch(input, init);
  } catch (error) {
    const tagged = { cause: error };
    taggedFetchFailures.add(tagged);
    throw tagged;
  }
};

function readField(value: unknown, field: string): unknown {
  if (!value || typeof value !== "object") return undefined;
  try {
    return (value as Record<string, unknown>)[field];
  } catch {
    return undefined;
  }
}

/**
 * Finds only identities registered at the fetch boundary. Traversal is limited
 * to `cause`, handles cycles, and treats throwing accessors as unverified.
 */
function isTaggedFetchFailure(error: unknown): boolean {
  const visited = new WeakSet<object>();
  let current = error;

  while (typeof current === "object" && current !== null) {
    if (taggedFetchFailures.has(current)) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    current = readField(current, "cause");
  }

  return false;
}

export function healthFailure(error: unknown, category: HealthFailureCategory): HealthFailure {
  const failure = { category, error };
  healthFailures.add(failure);
  return failure;
}

export function isHealthFailure(error: unknown): error is HealthFailure {
  if (typeof error !== "object" || error === null || !healthFailures.has(error)) return false;
  const category = readField(error, "category");
  return typeof category === "string" && HEALTH_CATEGORIES.has(category as HealthFailureCategory);
}

export function validatedErrorCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim();
  return /^(?:[0-9A-Z]{5}|PGRST[0-9]{3}|[A-Z][A-Z0-9_]{2,31})$/.test(code) ? code : undefined;
}

/** Raw message, details, and hint are intentionally never accepted. */
export function safeDiagnosticMessage(_value: unknown): undefined {
  return undefined;
}

export async function runHealthProbe(probe: HealthProbe): Promise<void> {
  let result: HealthQueryResult;

  try {
    result = await probe();
  } catch (error) {
    throw healthFailure(
      error,
      isTaggedFetchFailure(error)
        ? "network/fetch-exception"
        : "unexpected-application/configuration"
    );
  }

  try {
    if (!result || typeof result !== "object") {
      throw healthFailure(result, "unexpected-application/configuration");
    }

    if (!("error" in result)) {
      throw healthFailure(result, "unexpected-application/configuration");
    }

    const responseError = (result as { error: unknown }).error;
    if (responseError) throw healthFailure(responseError, "postgrest-response");
  } catch (error) {
    if (isHealthFailure(error)) throw error;
    throw healthFailure(error, "unexpected-application/configuration");
  }
}

export function logHealthFailure(
  failure: HealthFailure,
  elapsedMs: number,
  logger: (...args: unknown[]) => void = console.warn
): void {
  const candidate = failure.category === "postgrest-response" ? failure.error : undefined;
  const rawStatus = readField(candidate, "status");
  const status =
    typeof rawStatus === "number" && Number.isFinite(rawStatus) && rawStatus >= 100 && rawStatus <= 599
      ? rawStatus
      : undefined;
  const code = validatedErrorCode(readField(candidate, "code"));
  const durationMs = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : 0;

  const diagnostic: HealthDiagnostic = {
    category: failure.category,
    ...(status === undefined ? {} : { status }),
    ...(code === undefined ? {} : { code }),
    durationMs,
  };

  logger("[health] database probe failed", diagnostic);
}
