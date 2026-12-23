// Supabase via its Management API, with a personal access token the user pastes (sbp_…).
// Everything SQL goes through POST /v1/projects/{ref}/database/query, which Supabase marks beta:
// it returns the last statement's rows as a JSON array, or an error body with a message.
import {
  dryRunRefusal,
  parseMigration,
  touchedColumns,
  withoutConcurrently,
  type MigrationColumn,
  type MigrationTable,
  type MigrationView,
  type SupabaseStatus,
  type ToolContext,
} from "@shipwith/core";
import type { Env } from "../env";
import { getConnector, putConnector } from "./store";

export interface SupabaseProject {
  ref: string;
  name: string;
  region: string;
}

const apiBase = (env: Env) => (env.SUPABASE_API_BASE ?? "https://api.supabase.com").replace(/\/$/, "");
export const dashboardUrl = (ref: string) => `https://supabase.com/dashboard/project/${ref}/editor`;

export class SupabaseError extends Error {}

async function call<T>(env: Env, token: string, path: string, init: RequestInit = {}): Promise<T> {
  // Migrations can take a while; anything slower than two minutes is treated as a failure.
  const res = await fetch(`${apiBase(env)}${path}`, {
    signal: AbortSignal.timeout(120_000),
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const b = body as { message?: string; error?: string } | string | null;
    const msg = typeof b === "string" ? b : (b?.message ?? b?.error ?? `HTTP ${res.status}`);
    throw new SupabaseError(res.status === 401 ? "Supabase rejected the access token. Reconnect Supabase under Connect Apps." : msg.replace(/^Failed to run sql query:\s*/i, "").replace(/^ERROR:\s+(?:[0-9A-Z]{5}:\s*)?/, ""));
  }
  return body as T;
}

export async function listSupabaseProjects(env: Env, token: string): Promise<SupabaseProject[]> {
  const list = await call<{ id: string; ref?: string; name: string; region: string }[]>(env, token, "/v1/projects");
  return list.map((p) => ({ ref: p.ref ?? p.id, name: p.name, region: p.region }));
}

export async function saveSupabase(env: Env, accountId: string, token: string): Promise<{ projects: SupabaseProject[] }> {
  const projects = await listSupabaseProjects(env, token);
  await putConnector(env, accountId, "supabase", { token }, { projects, last4: token.slice(-4), connectedAt: Date.now() });
  return { projects };
}

/** Run SQL on a project; resolves to the last statement's rows. */
export type Query = (sql: string, readOnly?: boolean) => Promise<Record<string, unknown>[]>;

export function queryFor(env: Env, token: string, ref: string): Query {
  return async (sql, readOnly) => {
    const rows = await call<unknown>(env, token, `/v1/projects/${ref}/database/query`, { method: "POST", body: JSON.stringify({ query: sql, ...(readOnly ? { read_only: true } : {}) }) });
    return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
  };
}

/**
 * Which Supabase project a tool call means: the one named (by name or ref), else the one linked
 * to the agent's shipwith project, else the only one connected.
 */
export async function resolveSupabase(env: Env, accountId: string, botId: string, named?: string): Promise<{ token: string; project: SupabaseProject } | { error: string }> {
  const conn = await getConnector<{ token: string }>(env, accountId, "supabase");
  if (!conn) return { error: "Supabase isn't connected. Ask the user to connect it under Connect Apps (it takes a personal access token)." };
  const projects = (conn.public.projects as SupabaseProject[] | undefined) ?? [];
  let project: SupabaseProject | undefined;
  if (named) {
    const n = named.toLowerCase();
    project = projects.find((p) => p.ref === named || p.name.toLowerCase() === n);
    if (!project) return { error: `No Supabase project "${named}". Connected projects: ${projects.map((p) => `${p.name} (${p.ref})`).join(", ") || "none"}.` };
  } else {
    const linked = await env.DB.prepare(`SELECT p.supabase_ref AS ref FROM projects p JOIN bots b ON b.project_id = p.id WHERE b.id = ?`).bind(botId).first<{ ref: string | null }>();
    project = projects.find((p) => p.ref === linked?.ref) ?? (projects.length === 1 ? projects[0] : undefined);
    if (!project) return { error: `Which Supabase project? Pass project. Connected: ${projects.map((p) => `${p.name} (${p.ref})`).join(", ")}.` };
  }
  return { token: conn.config.token, project };
}

// ---------------------------------------------------------------- introspection

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const ident = (s: string) => s.split(".").map((p) => `"${p.replace(/"/g, '""')}"`).join(".");
const splitName = (t: string) => (t.includes(".") ? (t.split(".", 2) as [string, string]) : (["public", t] as [string, string]));

interface TableInfo {
  exists: boolean;
  columns: Omit<MigrationColumn, "touched">[];
  pk: string | null;
  rowCount: number | null;
}

async function tableInfo(q: Query, table: string): Promise<TableInfo> {
  const [schema, name] = splitName(table);
  const reg = lit(`${ident(table)}`);
  const rows = await q(
    `select c.column_name as name, c.udt_name as type,
       exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
               where i.indrelid = to_regclass(${reg}) and i.indisprimary and a.attname = c.column_name) as pk,
       exists (select 1 from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
               where i.indrelid = to_regclass(${reg}) and a.attname = c.column_name) as indexed,
       (select json_build_object('table', case when n2.nspname = 'public' then cl2.relname else n2.nspname || '.' || cl2.relname end, 'column', a2.attname)
          from pg_constraint k
          join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
          join pg_class cl2 on cl2.oid = k.confrelid
          join pg_namespace n2 on n2.oid = cl2.relnamespace
          join pg_attribute a2 on a2.attrelid = k.confrelid and a2.attnum = k.confkey[1]
         where k.conrelid = to_regclass(${reg}) and k.contype = 'f' and a.attname = c.column_name limit 1) as fk,
       (select case when cl.reltuples > 100000 then cl.reltuples::bigint end from pg_class cl where cl.oid = to_regclass(${reg})) as estimate
     from information_schema.columns c
     where c.table_schema = ${lit(schema)} and c.table_name = ${lit(name)}
     order by c.ordinal_position`,
    true,
  );
  if (!rows.length) return { exists: false, columns: [], pk: null, rowCount: null };
  const columns = rows.map((r) => ({
    name: String(r.name),
    type: String(r.type).replace(/^_/, "") + (String(r.type).startsWith("_") ? "[]" : ""),
    pk: !!r.pk,
    indexed: !!r.indexed,
    fk: (typeof r.fk === "string" ? JSON.parse(r.fk) : r.fk) as MigrationColumn["fk"],
  }));
  const estimate = rows[0].estimate == null ? null : Number(rows[0].estimate);
  const rowCount = estimate ?? Number((await q(`select count(*)::bigint as n from ${ident(table)}`, true))[0]?.n ?? 0);
  return { exists: true, columns, pk: columns.find((c) => c.pk)?.name ?? null, rowCount };
}

const LABEL_COLUMNS = ["name", "title", "slug", "username", "email", "label", "handle"];

/** Sample rows: the same rows each time (by primary key) so the card shows them changing. */
async function sampleRows(q: Query, table: string, info: TableInfo, keys: unknown[]): Promise<{ rows: Record<string, unknown>[]; keys: unknown[] }> {
  if (!info.exists) return { rows: [], keys };
  const order = info.pk ? ident(info.pk) : "ctid";
  let rows: Record<string, unknown>[] = [];
  if (info.pk && keys.length) {
    rows = await q(`select * from ${ident(table)} where ${ident(info.pk)}::text in (${keys.map((k) => lit(String(k))).join(", ")}) order by ${order}`, true);
  }
  if (!rows.length) {
    rows = await q(`select * from ${ident(table)} order by ${order} limit 5`, true);
    keys = info.pk ? rows.map((r) => r[info.pk!]) : [];
  }
  return { rows, keys };
}

async function fkLabels(q: Query, info: TableInfo, rows: Record<string, unknown>[], cache: Map<string, TableInfo>): Promise<MigrationTable["labels"]> {
  const out: MigrationTable["labels"] = {};
  for (const col of info.columns) {
    if (!col.fk) continue;
    const ids = [...new Set(rows.map((r) => r[col.name]).filter((v) => v != null).map(String))];
    if (!ids.length) continue;
    let target = cache.get(col.fk.table);
    if (!target) cache.set(col.fk.table, (target = await tableInfo(q, col.fk.table)));
    const label = LABEL_COLUMNS.find((l) => target!.columns.some((c) => c.name === l));
    if (!label) continue;
    const found = await q(`select ${ident(col.fk.column)}::text as id, ${ident(label)}::text as label from ${ident(col.fk.table)} where ${ident(col.fk.column)}::text in (${ids.map(lit).join(", ")})`, true);
    out[col.name] = Object.fromEntries(found.map((r) => [String(r.id), String(r.label)]));
  }
  return out;
}

// ---------------------------------------------------------------- tools

const status = (project: SupabaseProject, ok: boolean, text: string): SupabaseStatus => ({ kind: "supabase-status", project: { ref: project.ref, name: project.name }, ok, text });

export async function supabaseSchema(q: Query, project: SupabaseProject, only?: string[]) {
  const rows = await q(
    `select case when table_schema = 'public' then table_name else table_schema || '.' || table_name end as t
       from information_schema.tables
      where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog','information_schema','auth','storage','realtime','supabase_functions','extensions','graphql','graphql_public','vault','pgsodium','net','cron','supabase_migrations','pgbouncer')
      order by table_schema, table_name limit 80`,
    true,
  );
  const names = rows.map((r) => String(r.t)).filter((t) => !only?.length || only.includes(t));
  const lines: string[] = [];
  for (const t of names) {
    const info = await tableInfo(q, t);
    const cols = info.columns.map((c) => `${c.name} ${c.type}${c.pk ? " pk" : ""}${c.fk ? ` → ${c.fk.table}.${c.fk.column}` : ""}${c.indexed && !c.pk ? " (indexed)" : ""}`);
    lines.push(`${t} (~${info.rowCount ?? 0} rows): ${cols.join(", ")}`);
  }
  return {
    ok: true,
    output: `Supabase project ${project.name} (${project.ref}), ${names.length} table${names.length === 1 ? "" : "s"}:\n${lines.join("\n") || "(no tables)"}`,
    data: status(project, true, `Read ${project.name}'s schema`),
  };
}

export async function supabaseQuery(q: Query, project: SupabaseProject, sql: string) {
  const rows = await q(sql, true);
  return { ok: true, output: `${rows.length} row${rows.length === 1 ? "" : "s"}${rows.length > 200 ? " (first 200)" : ""}:\n${JSON.stringify(rows.slice(0, 200))}`, data: status(project, true, `Queried ${project.name}`) };
}

export async function dryRun(q: Query, sql: string): Promise<{ ok: true; statements: number } | { ok: false; error: string }> {
  const statements = parseMigration(sql);
  if (!statements.length) return { ok: false, error: "The migration is empty." };
  const refused = dryRunRefusal(sql);
  if (refused) return { ok: false, error: refused };
  try {
    await q(`begin;\n${statements.map((s) => withoutConcurrently(s.sql)).join(";\n")};\nrollback;`);
    return { ok: true, statements: statements.length };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function supabaseDryRun(q: Query, project: SupabaseProject, sql: string) {
  const r = await dryRun(q, sql);
  return r.ok
    ? { ok: true, output: `Dry run on ${project.name} succeeded: all ${r.statements} statements ran inside a transaction and were rolled back. Nothing changed.`, data: status(project, true, `Dry-ran it on ${project.name}`) }
    : { ok: false, output: `Dry run on ${project.name} failed (nothing changed): ${r.error}`, data: status(project, false, `Dry run failed on ${project.name}`) };
}

/** Durable state for one apply, saved after every statement so an engine retry resumes instead of repeating. */
interface ApplyState {
  view: MigrationView;
  keys: Record<string, unknown[]>;
  inflight: number | null;
}

export interface ApplyIO {
  q: Query;
  load(): ApplyState | null;
  save(s: ApplyState): void;
  ctx: ToolContext;
}

function summarise(t: MigrationTable, touched: string[], indexed: boolean): string {
  const n = (t.rowCount ?? 0).toLocaleString("en-US");
  if (t.created) return `New table, ${n} row${t.rowCount === 1 ? "" : "s"}`;
  const cols = touched.length ? ` · ${touched.join(", ")} filled in` : "";
  return `${n} ${t.name}${cols}${indexed ? ", indexed" : ""}`;
}

export async function applyMigration(io: ApplyIO, project: SupabaseProject, name: string, sql: string, summaries: Record<string, string> = {}) {
  const statements = parseMigration(sql);
  let st = io.load();
  const finished = (s: ApplyState) => {
    const v = s.view;
    const took = ((v.finishedAt! - v.startedAt) / 1000).toFixed(1);
    const output =
      v.status === "applied"
        ? `Applied ${name} to ${project.name} in ${took}s: ${v.steps.length} statements across ${v.tables.length} table${v.tables.length === 1 ? "" : "s"}.\n${v.tables.map((t) => `- ${t.name}: ${t.summary}`).join("\n")}`
        : `Migration ${name} on ${project.name} stopped: ${v.error}\nApplied before the failure: ${v.steps.filter((x) => x.status === "done").length} of ${v.steps.length} statements. Statements are applied one at a time, so the earlier ones are in place.`;
    return { ok: v.status === "applied", output, data: v };
  };
  if (st && (st.view.status === "applied" || st.view.status === "failed")) return finished(st);

  if (!st) {
    if (!statements.length) return { ok: false, output: "The migration is empty." };
    const tableNames = [...new Set(statements.map((s) => s.table).filter((t): t is string => !!t))];
    st = {
      view: {
        name,
        project: { ref: project.ref, name: project.name },
        status: "checking",
        startedAt: Date.now(),
        finishedAt: null,
        error: null,
        tables: tableNames.map((t) => ({ name: t, status: "pending", created: false, columns: [], rows: [], labels: {}, rowCount: null, summary: null })),
        steps: statements.map((s, index) => ({ index, sql: s.sql, kind: s.kind, table: s.table, status: "pending", ms: null })),
        current: null,
        dashboardUrl: dashboardUrl(project.ref),
      },
      keys: {},
      inflight: null,
    };
    io.save(st);
    io.ctx.progress(st.view);
  }
  if (st.view.status === "checking") {
    // Never touch the database with a migration that fails as a whole. An interrupted check starts
    // over: it's rolled back either way.
    const check = await dryRun(io.q, sql);
    if (!check.ok) {
      st.view.status = "failed";
      st.view.error = `The dry run failed, so nothing was applied: ${check.error}`;
      st.view.finishedAt = Date.now();
      io.save(st);
      io.ctx.progress(st.view);
      return finished(st);
    }
    st.view.status = "running";
    io.save(st);
  } else if (st.inflight != null) {
    // The engine retried this step while a statement was in flight; we can't know if it landed.
    const i = st.inflight;
    st.view.steps[i].status = "failed";
    st.view.status = "failed";
    st.view.error = `Interrupted while running statement ${i + 1} (${st.view.steps[i].sql.slice(0, 80)}…). Check the database before retrying.`;
    st.view.finishedAt = Date.now();
    st.inflight = null;
    io.save(st);
    io.ctx.progress(st.view);
    return finished(st);
  }

  const v = st.view;
  const infoCache = new Map<string, TableInfo>();
  const touched = new Map<string, Set<string>>();
  const indexed = new Map<string, boolean>();
  for (const step of v.steps) {
    if (step.table) {
      for (const c of touchedColumns(step.sql)) touched.set(step.table, (touched.get(step.table) ?? new Set()).add(c));
      if (statements[step.index].index) indexed.set(step.table, true);
    }
  }

  const snapshot = async (table: MigrationTable) => {
    const info = await tableInfo(io.q, table.name);
    infoCache.set(table.name, info);
    const { rows, keys } = await sampleRows(io.q, table.name, info, st!.keys[table.name] ?? []);
    st!.keys[table.name] = keys;
    const t = touched.get(table.name) ?? new Set();
    table.columns = info.columns.map((c) => ({ ...c, touched: t.has(c.name) }));
    table.rows = rows;
    table.rowCount = info.rowCount;
    table.labels = await fkLabels(io.q, info, rows, infoCache);
  };

  for (const step of v.steps) {
    if (step.status === "done") continue;
    const table = v.tables.find((t) => t.name === step.table);
    if (table && table.status === "pending") {
      table.status = "running";
      table.created = /^\s*create\s+(?:(?:global|local)\s+)?(?:temp(?:orary)?\s+|unlogged\s+)?table/i.test(step.sql);
      await snapshot(table); // the "before" picture
    }
    step.status = "running";
    v.current = step.index;
    st.inflight = step.index;
    io.save(st);
    io.ctx.progress(v);
    const t0 = Date.now();
    try {
      await io.q(step.sql);
    } catch (err) {
      step.status = "failed";
      step.ms = Date.now() - t0;
      if (table) table.status = "failed";
      v.status = "failed";
      v.error = `Statement ${step.index + 1} failed: ${(err as Error).message}`;
      v.finishedAt = Date.now();
      v.current = null;
      st.inflight = null;
      io.save(st);
      io.ctx.progress(v);
      return finished(st);
    }
    step.status = "done";
    step.ms = Date.now() - t0;
    st.inflight = null;
    if (table) {
      await snapshot(table);
      const rest = v.steps.some((s) => s.table === table.name && s.status === "pending");
      if (!rest) {
        table.status = "done";
        table.summary = summaries[table.name] ?? summarise(table, [...(touched.get(table.name) ?? [])], !!indexed.get(table.name));
      }
    }
    io.save(st);
    io.ctx.progress(v);
  }
  v.status = "applied";
  v.current = null;
  v.finishedAt = Date.now();
  io.save(st);
  io.ctx.progress(v);
  return finished(st);
}
