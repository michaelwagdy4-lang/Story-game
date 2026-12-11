// A throwaway PostgreSQL 16 server for the load test's staging mode.
//
// PGlite (the default database of scripts/lib/local-supabase.mjs) runs one
// query at a time, which hides lock contention and makes every number a
// queueing artefact. This starts a real `postgres` server in a temporary
// directory, with the normal durability settings (fsync, synchronous_commit)
// and pg_stat_statements, and hands local-supabase.mjs a pooled connection
// with the same `exec` / `query` / `close` surface PGlite has.
//
// Needs the PostgreSQL 16 server binaries (`/usr/lib/postgresql/16/bin`).
// When run as root, the server runs as the `postgres` user, as initdb requires.

import { execFileSync, spawnSync } from "node:child_process";
import { chownSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/16/bin";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export function postgresAvailable() {
  return existsSync(path.join(BIN, "initdb")) && existsSync(path.join(BIN, "pg_ctl"));
}

/**
 * Starts the server and returns { url, exec, query, close, pool, stats }.
 * `poolSize` is the number of connections the emulated PostgREST may hold,
 * like PostgREST's own pool in front of a Supabase database.
 */
export async function startLocalPostgres({ poolSize = 15, maxConnections = 60, log = () => {} } = {}) {
  if (!postgresAvailable()) throw new Error(`PostgreSQL server binaries not found in ${BIN}`);
  const asRoot = process.getuid?.() === 0;
  const dir = mkdtempSync(path.join(os.tmpdir(), "sq-pg-"));
  // `detached`: pg_ctl start leaves the server running, and the server would
  // inherit captured stdout/stderr pipes, so spawnSync would never return.
  const run = (binary, args, { detached = false } = {}) => {
    const command = path.join(BIN, binary);
    const options = { encoding: "utf8", timeout: 120_000, ...(detached ? { stdio: "ignore" } : {}) };
    const result = asRoot
      ? spawnSync("runuser", ["-u", "postgres", "--", command, ...args], options)
      : spawnSync(command, args, options);
    if (result.status !== 0) throw new Error(`${binary} failed: ${result.stderr || result.stdout || result.error?.message || ""}`);
    return result.stdout;
  };
  if (asRoot) chownSync(dir, Number(execFileSync("id", ["-u", "postgres"]).toString()), Number(execFileSync("id", ["-g", "postgres"]).toString()));
  const data = path.join(dir, "data");
  run("initdb", ["-D", data, "-A", "trust", "-U", "postgres", "--encoding=UTF8", "--locale=C.UTF-8"]);
  const port = await freePort();
  const options = [
    `-p ${port}`,
    `-k ${dir}`,
    "-c listen_addresses=127.0.0.1",
    `-c max_connections=${maxConnections}`,
    "-c shared_preload_libraries=pg_stat_statements",
    "-c pg_stat_statements.track=all",
    "-c log_lock_waits=on",
    "-c deadlock_timeout=200ms",
    "-c timezone=UTC",
  ].join(" ");
  run("pg_ctl", ["-D", data, "-o", options, "-l", path.join(dir, "server.log"), "-w", "start"], { detached: true });
  log(`postgres 16 on :${port} (max_connections ${maxConnections}, pool ${poolSize})`);

  const admin = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres" });
  await admin.connect();
  await admin.query("create database storyquest");
  await admin.end();

  const types = pgliteLikeTypes;
  const url = `postgres://postgres@127.0.0.1:${port}/storyquest`;
  const pool = new pg.Pool({ connectionString: url, max: poolSize, types });
  // pool.end() can return before every idle client has disconnected; the
  // fast shutdown in close() then terminates those backends (57P01), which
  // the pool reports as an 'error' event. Without a listener that becomes an
  // unhandled error in the test run, although nothing failed.
  pool.on("error", () => undefined);
  await pool.query("create extension if not exists pg_stat_statements");

  let closed = false;
  return {
    url,
    pool,
    exec: sql => pool.query(sql),
    query: (sql, params) => pool.query(sql, params),
    ...statsFor(pool),
    lockWaitLogLines: () => {
      const result = spawnSync("grep", ["-c", "still waiting for", path.join(dir, "server.log")], { encoding: "utf8" });
      return Number(result.stdout.trim() || 0);
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await pool.end().catch(() => undefined);
      try {
        run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Load counters of one database through any pool: used by the load test. */
export function statsFor(pool) {
  return {
    /** Server-wide counters, read before and after a level to compute its load. */
    stats: async () => {
      const [database, activity] = await Promise.all([
        pool.query(
          `select xact_commit::bigint, xact_rollback::bigint, deadlocks::bigint, blks_hit::bigint, blks_read::bigint,
                  tup_returned::bigint, tup_fetched::bigint, tup_inserted::bigint, tup_updated::bigint, tup_deleted::bigint
             from pg_stat_database where datname = 'storyquest'`
        ),
        pool.query(
          `select count(*)::int as connections,
                  count(*) filter (where state = 'active')::int as active,
                  count(*) filter (where wait_event_type = 'Lock')::int as lock_waits
             from pg_stat_activity where datname = 'storyquest' and pid <> pg_backend_pid()`
        ),
      ]);
      return { ...database.rows[0], ...activity.rows[0] };
    },
    topStatements: async (limit = 8) =>
      (
        await pool.query(
          `select calls::bigint, round(total_exec_time)::bigint as total_ms, round(mean_exec_time::numeric, 2)::float8 as mean_ms,
                  round(max_exec_time::numeric, 1)::float8 as max_ms, left(regexp_replace(query, '\\s+', ' ', 'g'), 110) as query
             from pg_stat_statements
            where query not ilike '%pg_stat%'
            order by total_exec_time desc limit $1`,
          [limit]
        )
      ).rows,
    resetStatements: () => pool.query("select pg_stat_statements_reset()"),
  };
}

/** The same JS values PGlite returns, so the emulator's JSON matches either way. */
export const pgliteLikeTypes = {
  getTypeParser(oid, format) {
    if (oid === 20) return value => Number(value); // int8
    if (oid === 1082) return value => new Date(`${value}T00:00:00.000Z`); // date
    return pg.types.getTypeParser(oid, format);
  },
};
