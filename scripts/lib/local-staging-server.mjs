#!/usr/bin/env node
// Runs the local staging backend in its OWN process: a real PostgreSQL 16
// server plus the Supabase HTTP stand-in (local-supabase.mjs) on top of it.
//
// The load test spawns this so the simulated players (in the test's process)
// and the backend do not share one JavaScript thread; otherwise the test's own
// event loop would be measured as server latency.
//
// Prints one JSON line {"ready":true,"url":...,"databaseUrl":...,"users":{...}}
// on stdout when it is ready; stops cleanly on SIGTERM.

import path from "node:path";
import { startLocalPostgres } from "./local-postgres.mjs";
import { startLocalSupabase } from "./local-supabase.mjs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const users = JSON.parse(process.env.STAGING_USERS ?? "{}");
const poolSize = Number(process.env.STAGING_POOL ?? 15);
const log = (...args) => console.error("[staging]", ...args);

const database = await startLocalPostgres({ poolSize, log });
let supabase;
try {
  supabase = await startLocalSupabase({ root: ROOT, users, database, log });
} catch (error) {
  await database.close();
  throw error;
}
const ids = Object.fromEntries(Object.entries(users).map(([email, account]) => [email, account.id]));
console.log(JSON.stringify({ ready: true, url: supabase.url, databaseUrl: database.url, users: ids, pid: process.pid }));

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await supabase.close?.().catch(() => undefined);
  await database.close().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
