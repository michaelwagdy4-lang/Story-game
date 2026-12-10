#!/usr/bin/env node
// Applies pending supabase/migrations/*.sql to a STAGING database, one
// transaction per migration, recording each version in
// supabase_migrations.schema_migrations exactly like the Supabase CLI does.
//
//   STAGING_DATABASE_URL=postgres://... STAGING_CONFIRM=staging node scripts/apply-migrations.mjs
//
// Production migrations stay manual (supabase/manual/*.sql in the SQL editor);
// this script refuses to run without STAGING_CONFIRM=staging, and refuses a
// database whose project URL matches PRODUCTION_SUPABASE_URL when that is set.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const ROOT = path.resolve(import.meta.dirname, "..");
const url = process.env.STAGING_DATABASE_URL;
if (process.env.STAGING_CONFIRM !== "staging") {
  console.error("Refusing: set STAGING_CONFIRM=staging (this script is for the staging database only).");
  process.exit(1);
}
if (!url) {
  console.error("STAGING_DATABASE_URL is required.");
  process.exit(1);
}
const productionRef = process.env.PRODUCTION_SUPABASE_URL?.match(/https:\/\/([a-z0-9]+)\./)?.[1];
if (productionRef && url.includes(productionRef)) {
  console.error("Refusing: STAGING_DATABASE_URL points at the production project.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query("create schema if not exists supabase_migrations");
  await client.query(
    "create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text)"
  );
  const applied = new Set(
    (await client.query("select version from supabase_migrations.schema_migrations")).rows.map(row => row.version)
  );
  const dir = path.join(ROOT, "supabase", "migrations");
  const files = (await readdir(dir)).filter(name => /^\d+_.+\.sql$/.test(name)).sort();
  let count = 0;
  for (const file of files) {
    const [version, ...rest] = file.replace(/\.sql$/, "").split("_");
    if (applied.has(version)) continue;
    const sql = await readFile(path.join(dir, file), "utf8");
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)", [
        version,
        rest.join("_"),
      ]);
      await client.query("commit");
      count += 1;
      console.log(`applied ${file}`);
    } catch (error) {
      await client.query("rollback");
      console.error(`FAILED ${file}: ${error.message}`);
      process.exit(1);
    }
  }
  console.log(`${count} migration(s) applied, ${applied.size} already present.`);
} finally {
  await client.end();
}
