// A tiny in-memory stand-in for the PostgREST client, used by the API-layer
// regression tests. It supports exactly the query shapes `worker/repo.ts` uses:
// select (with an optional exact count)/eq/neq/lt/in/or(ilike)/order/limit/range/
// maybeSingle, insert/update/delete and rpc.
//
// The point is to exercise the *router contract* — especially H1, that player
// payloads never contain card answers — without needing a live database.

export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

const embedAlias = (column: string) => column.replace(/\(.*\)$/, "");

// PostgREST embed alias → foreign-key column on the parent row.
const FOREIGN_KEYS: Record<string, string> = {
  cards: "card_id",
  stories: "story_id",
  story_stages: "stage_id",
};

function embedsOf(columns?: string): string[] {
  return (columns ?? "")
    .split(",")
    .map(part => part.trim())
    .filter(part => part.includes("("));
}

class Builder {
  private filters: { column: string; value: unknown; negate: boolean }[] = [];
  private inFilters: { column: string; values: unknown[] }[] = [];
  private orderBy: { column: string; ascending: boolean } | null = null;
  private rowLimit: number | null = null;
  private rowOffset = 0;
  private ltFilters: { column: string; value: unknown }[] = [];
  private orIlike: { column: string; term: string; exact: boolean }[] | null = null;
  private countMode: { head: boolean } | null = null;
  private deleteMode = false;
  private updatePatch: Row | null = null;

  constructor(
    private readonly table: string,
    private readonly tables: Tables,
    private readonly embeds: string[] = []
  ) {}

  private get rows(): Row[] {
    return this.tables[this.table] ?? [];
  }

  select(columns?: string, options?: { count?: "exact"; head?: boolean }) {
    const next = new Builder(this.table, this.tables, embedsOf(columns)).copyFrom(this);
    if (options?.count) next.countMode = { head: options.head === true };
    return next;
  }

  lt(column: string, value: unknown) {
    this.ltFilters.push({ column, value });
    return this;
  }

  /** Supports `col.ilike.*term*` and `col.eq.value` alternatives only. */
  or(expression: string) {
    this.orIlike = expression.split(",").map(part => {
      const equal = /^(\w+)\.eq\.(.*)$/.exec(part);
      if (equal) return { column: equal[1], term: equal[2], exact: true };
      const match = /^(\w+)\.ilike\.\*(.*)\*$/.exec(part);
      if (!match) throw new Error(`fake-supabase: unsupported or() filter ${part}`);
      return { column: match[1], term: match[2].toLowerCase(), exact: false };
    });
    return this;
  }

  range(from: number, to: number) {
    this.rowOffset = from;
    this.rowLimit = to - from + 1;
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, value, negate: false });
    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push({ column, value, negate: true });
    return this;
  }

  /** PostgREST `is` (null checks): a missing column counts as null. */
  is(column: string, value: null) {
    this.filters.push({ column, value, negate: false });
    return this;
  }

  in(column: string, values: unknown[]) {
    this.inFilters.push({ column, values });
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderBy = { column, ascending: options?.ascending !== false };
    return this;
  }

  limit(value: number) {
    this.rowLimit = value;
    return this;
  }

  update(patch: Row) {
    this.updatePatch = patch;
    return this;
  }

  delete() {
    this.deleteMode = true;
    return this;
  }

  insert(values: Row | Row[]) {
    const list = Array.isArray(values) ? values : [values];
    const inserted = list.map(value => {
      const row = { ...value } as Row;
      if (row.id === undefined) row.id = this.rows.length + 1;
      this.rows.push(row);
      return row;
    });
    return {
      select: () => ({
        single: async () => ({ data: inserted[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: inserted[0] ?? null, error: null }),
        then: (
          onfulfilled?: (value: { data: Row[]; error: null }) => unknown
        ) => Promise.resolve({ data: inserted, error: null as null }).then(onfulfilled),
      }),
    };
  }

  upsert(value: Row, _options?: { onConflict?: string }) {
    const existing = this.rows.find(row => row.id === value.id);
    if (existing) Object.assign(existing, value);
    else this.rows.push({ ...value });
    return Promise.resolve({ data: null, error: null as null });
  }

  maybeSingle() {
    const resolved = this.resolve();
    return Promise.resolve({ data: resolved[0] ?? null, error: null });
  }

  single() {
    const resolved = this.resolve();
    return Promise.resolve({
      data: resolved[0] ?? null,
      error: resolved.length ? null : { message: "no rows", code: "PGRST116" },
    });
  }

  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: { data: Row[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    if (this.countMode && !this.updatePatch && !this.deleteMode) {
      const count = this.matching().length;
      const data = this.countMode.head ? [] : this.resolve();
      return Promise.resolve({ data, error: null as null, count }).then(onfulfilled, onrejected);
    }
    return Promise.resolve({ data: this.resolve(), error: null as null }).then(onfulfilled, onrejected);
  }

  private copyFrom(other: Builder): Builder {
    this.filters = [...other.filters];
    this.inFilters = [...other.inFilters];
    this.orderBy = other.orderBy;
    this.rowLimit = other.rowLimit;
    this.rowOffset = other.rowOffset;
    this.ltFilters = [...other.ltFilters];
    this.orIlike = other.orIlike;
    this.countMode = other.countMode;
    this.deleteMode = other.deleteMode;
    this.updatePatch = other.updatePatch;
    return this;
  }

  private matching(): Row[] {
    return this.rows.filter(
      row =>
        this.filters.every(filter => {
          const actual = row[filter.column];
          const matches = filter.value === null ? actual === null || actual === undefined : actual === filter.value;
          return filter.negate ? !matches : matches;
        }) &&
        this.inFilters.every(filter =>
          filter.values.some(value => String(value) === String(row[filter.column]))
        ) &&
        this.ltFilters.every(filter => (row[filter.column] as never) < (filter.value as never)) &&
        (!this.orIlike ||
          this.orIlike.some(({ column, term, exact }) =>
            exact
              ? String(row[column] ?? "") === term
              : String(row[column] ?? "").toLowerCase().includes(term)
          ))
    );
  }

  private resolve(): Row[] {
    if (this.updatePatch) {
      return this.matching().map(row => Object.assign(row, this.updatePatch));
    }
    if (this.deleteMode) {
      const doomed = new Set(this.matching());
      this.tables[this.table] = this.rows.filter(row => !doomed.has(row));
      return [];
    }

    let result = this.matching();
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      result = [...result].sort((a, b) => {
        const left = a[column];
        const right = b[column];
        if (left === right) return 0;
        const comparison = (left as never) > (right as never) ? 1 : -1;
        return ascending ? comparison : -comparison;
      });
    }
    if (this.rowOffset || this.rowLimit !== null) {
      result = result.slice(this.rowOffset, this.rowLimit === null ? undefined : this.rowOffset + this.rowLimit);
    }
    return result.map(row => this.hydrate(row));
  }

  private hydrate(row: Row): Row {
    const copy: Row = { ...row };
    for (const embed of this.embeds) {
      const alias = embedAlias(embed);
      const source = row[FOREIGN_KEYS[alias] ?? `${alias}_id`];
      if (source !== undefined && copy[alias] === undefined) {
        copy[alias] = (this.tables[alias] ?? []).find(candidate => candidate.id === source) ?? null;
      }
    }
    return copy;
  }
}

export class FakeSupabase {
  readonly tables: Tables;
  readonly rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  rpcHandlers: Record<string, (args: Record<string, unknown>) => unknown> = {};

  constructor(tables: Tables) {
    this.tables = tables;
  }

  from(table: string) {
    return new Builder(table, this.tables);
  }

  rpc(name: string, args: Record<string, unknown>) {
    this.rpcCalls.push({ name, args });
    const handler = this.rpcHandlers[name];
    if (!handler) {
      return Promise.resolve({ data: null, error: { message: `unknown rpc ${name}`, code: "PGRST202" } });
    }
    try {
      return Promise.resolve({ data: handler(args), error: null });
    } catch (error) {
      return Promise.resolve({ data: null, error: { message: (error as Error).message, code: "P0001" } });
    }
  }

  /** Accounts made through `auth.admin`, keyed by id (password kept for assertions). */
  readonly authUsers: {
    id: string;
    email: string;
    password: string;
    emailConfirmedAt?: string | null;
    userMetadata?: Row;
    appMetadata?: Row;
  }[] = [];

  auth = {
    getUser: async (_token: string) => ({ data: { user: null }, error: { message: "not used" } }),
    admin: {
      createUser: async (input: {
        email: string;
        password: string;
        email_confirm?: boolean;
        user_metadata?: Row;
        app_metadata?: Row;
      }) => {
        if (this.authUsers.some(user => user.email === input.email)) {
          return { data: { user: null }, error: { message: "A user with this email address has already been registered", status: 422 } };
        }
        const id = `00000000-0000-4000-8000-${String(this.authUsers.length + 1).padStart(12, "0")}`;
        this.authUsers.push({
          id,
          email: input.email,
          password: input.password,
          // Optional keys appear only when given, so older assertions still match.
          ...(input.app_metadata ? { appMetadata: input.app_metadata } : {}),
          ...(input.app_metadata && input.email_confirm ? { emailConfirmedAt: new Date().toISOString() } : {}),
          ...(input.app_metadata && input.user_metadata ? { userMetadata: input.user_metadata } : {}),
        });
        return { data: { user: { id, email: input.email } }, error: null };
      },
      deleteUser: async (id: string) => {
        const index = this.authUsers.findIndex(user => user.id === id);
        if (index >= 0) this.authUsers.splice(index, 1);
        return { data: {}, error: null };
      },
      updateUserById: async (id: string, patch: { password?: string; email_confirm?: boolean }) => {
        let user = this.authUsers.find(entry => entry.id === id);
        if (!user) {
          user = { id, email: "", password: patch.password ?? "" };
          this.authUsers.push(user);
        }
        if (patch.password) user.password = patch.password;
        if (patch.email_confirm) user.emailConfirmedAt = user.emailConfirmedAt ?? new Date().toISOString();
        return { data: { user: { id } }, error: null };
      },
      getUserById: async (id: string) => {
        const user = this.authUsers.find(entry => entry.id === id);
        if (!user) return { data: { user: null }, error: { message: "User not found", status: 404 } };
        return {
          data: {
            user: { id, email: user.email, email_confirmed_at: user.emailConfirmedAt ?? null, app_metadata: user.appMetadata ?? {} },
          },
          error: null,
        };
      },
    },
  };

  storage = {
    from: (_bucket: string) => ({
      upload: async () => ({ error: null }),
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://example.test/${path}` } }),
    }),
  };
}
