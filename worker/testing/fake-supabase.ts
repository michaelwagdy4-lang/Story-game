// A tiny in-memory stand-in for the PostgREST client, used by the API-layer
// regression tests. It supports exactly the query shapes `worker/repo.ts` uses:
// select/eq/neq/order/limit/maybeSingle, insert/update/delete and rpc.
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
  private deleteMode = false;

  constructor(
    private readonly table: string,
    private readonly tables: Tables,
    private readonly embeds: string[] = []
  ) {}

  private get rows(): Row[] {
    return this.tables[this.table] ?? [];
  }

  select(columns?: string) {
    return new Builder(this.table, this.tables, embedsOf(columns)).copyFrom(this);
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, value, negate: false });
    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push({ column, value, negate: true });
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
    const updated = this.matching().map(row => Object.assign(row, patch));
    return new Resolved(updated);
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
    return Promise.resolve({ data: this.resolve(), error: null as null }).then(onfulfilled, onrejected);
  }

  private copyFrom(other: Builder): Builder {
    this.filters = [...other.filters];
    this.inFilters = [...other.inFilters];
    this.orderBy = other.orderBy;
    this.rowLimit = other.rowLimit;
    return this;
  }

  private matching(): Row[] {
    return this.rows.filter(
      row =>
        this.filters.every(filter => {
          const matches = row[filter.column] === filter.value;
          return filter.negate ? !matches : matches;
        }) &&
        this.inFilters.every(filter =>
          filter.values.some(value => String(value) === String(row[filter.column]))
        )
    );
  }

  private resolve(): Row[] {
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
    if (this.rowLimit !== null) result = result.slice(0, this.rowLimit);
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

class Resolved {
  constructor(private readonly data: Row[]) {}
  eq() {
    return this;
  }
  select() {
    return this;
  }
  then<TResult1 = unknown, TResult2 = never>(
    onfulfilled?: ((value: { data: Row[]; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve({ data: this.data, error: null as null }).then(onfulfilled, onrejected);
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

  auth = {
    getUser: async (_token: string) => ({ data: { user: null }, error: { message: "not used" } }),
  };

  storage = {
    from: (_bucket: string) => ({
      upload: async () => ({ error: null }),
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://example.test/${path}` } }),
    }),
  };
}
