// Postgres migration helpers: split a script into statements, label each Schema or Data, and
// find the table it touches. Used by the Supabase migration tools and the live migration card.

export type StatementKind = "Schema" | "Data";

export interface Statement {
  sql: string;
  kind: StatementKind;
  /** Table the statement touches ("workspaces", or "billing.invoices" outside public), if known. */
  table: string | null;
  /** Creates an index (the card marks the column with a bolt). */
  index: boolean;
  /** Uses CONCURRENTLY, which can't run inside a transaction block. */
  concurrently: boolean;
}

/**
 * Split SQL on top-level semicolons. Quotes ('...', "..."), dollar-quoted bodies ($$...$$,
 * $tag$...$tag$), line comments and block comments are respected, so function bodies and
 * strings containing ';' stay whole. Empty statements and comment-only chunks are dropped.
 */
export function splitSql(script: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  const n = script.length;
  const push = (end: number) => {
    const s = script.slice(start, end).trim();
    if (s && stripComments(s).trim()) out.push(s);
  };
  while (i < n) {
    const c = script[i];
    const next = script[i + 1];
    if (c === "-" && next === "-") {
      const nl = script.indexOf("\n", i);
      i = nl < 0 ? n : nl + 1;
    } else if (c === "/" && next === "*") {
      // Postgres block comments nest.
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (script[i] === "/" && script[i + 1] === "*") (depth++, (i += 2));
        else if (script[i] === "*" && script[i + 1] === "/") (depth--, (i += 2));
        else i++;
      }
    } else if (c === "'" || c === '"') {
      // E'...' strings take backslash escapes (E'\'' is one quote). The E must start a token, not end an identifier.
      const escapes = c === "'" && /[eE]/.test(script[i - 1] ?? "") && !/[\w$]/.test(script[i - 2] ?? "");
      i++;
      while (i < n) {
        if (escapes && script[i] === "\\") i += 2;
        else if (script[i] === c) {
          if (script[i + 1] === c) i += 2; // doubled quote is an escaped quote
          else break;
        } else i++;
      }
      i++;
    } else if (c === "$") {
      // $$ or $tag$ where the tag is an identifier (digits allowed after the first character).
      const tag = /[\w$]/.test(script[i - 1] ?? "") ? undefined : /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(script.slice(i))?.[0];
      if (tag) {
        const end = script.indexOf(tag, i + tag.length);
        i = end < 0 ? n : end + tag.length;
      } else i++;
    } else if (c === ";") {
      push(i);
      start = i + 1;
      i++;
    } else i++;
  }
  push(n);
  return out;
}

export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

const IDENT = String.raw`((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|[A-Za-z_][\w$]*))?)`;

function cleanName(raw: string): string {
  const parts = raw.split(/\s*\.\s*/).map((p) => p.replace(/^"|"$/g, ""));
  if (parts.length === 2 && parts[0].toLowerCase() === "public") return parts[1];
  return parts.join(".");
}

const TABLE_PATTERNS: [RegExp, StatementKind][] = [
  [new RegExp(String.raw`^create\s+(?:(?:global|local)\s+)?(?:temp(?:orary)?\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^drop\s+table\s+(?:if\s+exists\s+)?${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:${IDENT}\s+)?on\s+(?:only\s+)?${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^comment\s+on\s+(?:table|column)\s+${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^(?:create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?(?:"[^"]+"|\S+)\s+on\s+${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?trigger\s+\S+[\s\S]*?\son\s+${IDENT}`, "i"), "Schema"],
  [new RegExp(String.raw`^insert\s+into\s+${IDENT}`, "i"), "Data"],
  [new RegExp(String.raw`^update\s+(?:only\s+)?${IDENT}`, "i"), "Data"],
  [new RegExp(String.raw`^delete\s+from\s+(?:only\s+)?${IDENT}`, "i"), "Data"],
  [new RegExp(String.raw`^truncate\s+(?:table\s+)?(?:only\s+)?${IDENT}`, "i"), "Data"],
  [new RegExp(String.raw`^merge\s+into\s+${IDENT}`, "i"), "Data"],
  [new RegExp(String.raw`^copy\s+${IDENT}`, "i"), "Data"],
];

export function classifyStatement(sql: string): Statement {
  // WITH ... INSERT/UPDATE/DELETE: classify by the data-modifying statement after the CTEs.
  let body = stripComments(sql).trim();
  if (/^with\s/i.test(body)) {
    const m = /\)\s*(insert\s+into|update|delete\s+from)\s/i.exec(body);
    if (m) body = body.slice(m.index + 1).trim();
  }
  const index = /^create\s+(?:unique\s+)?index\b/i.test(body);
  const concurrently = /^(?:create\s+(?:unique\s+)?index|drop\s+index|reindex\s+\w+)\s+concurrently\b/i.test(body);
  for (const [re, kind] of TABLE_PATTERNS) {
    const m = re.exec(body);
    if (m) {
      // The index pattern captures the optional index name first; the table is the last group.
      const raw = m[m.length - 1] ?? m[1];
      return { sql, kind, table: cleanName(raw), index, concurrently };
    }
  }
  const kind: StatementKind = /^(insert|update|delete|truncate|merge|copy|select)\b/i.test(body) ? "Data" : "Schema";
  return { sql, kind, table: null, index, concurrently };
}

export function parseMigration(script: string): Statement[] {
  return splitSql(script).map(classifyStatement);
}

/**
 * Why a script can't be dry-run, or null. A dry run wraps the script in BEGIN … ROLLBACK, so any
 * statement that ends that transaction early (COMMIT; DROP TABLE …) would make what follows real,
 * and dblink runs SQL on a second connection the rollback never touches. Settings that change how
 * strings are quoted are refused too, because they'd make this splitter disagree with Postgres
 * about where statements end.
 */
export function dryRunRefusal(script: string): string | null {
  const TXN = /^(begin|start\s+transaction|commit|end|rollback|abort|savepoint|release|prepare\s+transaction)\b/i;
  for (const st of splitSql(script)) {
    const body = stripComments(st).trim();
    if (TXN.test(body)) return `"${body.split(/\s+/).slice(0, 2).join(" ")}" isn't allowed in a dry run: the dry run controls the transaction itself.`;
  }
  if (/\bdblink/i.test(script)) return "dblink isn't allowed in a dry run: it runs SQL outside the transaction that gets rolled back.";
  if (/standard_conforming_strings|backslash_quote/i.test(script)) return "Changing string quoting settings isn't allowed in a dry run.";
  return null;
}

/** For a dry run inside a transaction: CONCURRENTLY can't run there, the plain form checks the same thing. */
export function withoutConcurrently(sql: string): string {
  return sql.replace(/^(\s*(?:create\s+(?:unique\s+)?index|drop\s+index|reindex\s+\w+)\s+)concurrently\s+/i, "$1");
}

/** Columns a statement adds or changes on its table, for the card's green highlight. */
export function touchedColumns(sql: string): string[] {
  const body = stripComments(sql);
  const cols = new Set<string>();
  for (const m of body.matchAll(/add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?("?[A-Za-z_][\w$]*"?)/gi)) {
    const c = m[1].replace(/"/g, "");
    if (!/^(constraint|primary|foreign|unique|check)$/i.test(c)) cols.add(c);
  }
  for (const m of body.matchAll(/rename\s+column\s+"?[A-Za-z_][\w$]*"?\s+to\s+("?[A-Za-z_][\w$]*"?)/gi)) cols.add(m[1].replace(/"/g, ""));
  for (const m of body.matchAll(/alter\s+column\s+("?[A-Za-z_][\w$]*"?)/gi)) cols.add(m[1].replace(/"/g, ""));
  const set = /^\s*update\s[\s\S]*?\sset\s([\s\S]*?)(?:\sfrom\s|\swhere\s|\sreturning\s|$)/i.exec(body);
  if (set) for (const m of set[1].matchAll(/(?:^|,)\s*("?[A-Za-z_][\w$]*"?)\s*=/g)) cols.add(m[1].replace(/"/g, ""));
  const idx = /^\s*create\s+(?:unique\s+)?index[\s\S]*?\son\s[^(]+\(([^)]*)\)/i.exec(body);
  if (idx) for (const c of idx[1].split(",")) cols.add(c.trim().split(/\s+/)[0].replace(/"/g, ""));
  return [...cols].filter(Boolean);
}

// ---------------------------------------------------------------- the live migration card

export interface MigrationColumn {
  name: string;
  /** Short Postgres type: uuid, text, timestamptz, int8… */
  type: string;
  pk: boolean;
  /** Foreign key target, if any. */
  fk: { table: string; column: string } | null;
  /** New or changed by this migration. */
  touched: boolean;
  indexed: boolean;
}

export interface MigrationTable {
  name: string;
  status: "pending" | "running" | "done" | "failed";
  /** New table (created by this migration). */
  created: boolean;
  columns: MigrationColumn[];
  /** Up to 5 sample rows, keyed by column name. */
  rows: Record<string, unknown>[];
  /** Labels for foreign-key values: column → id → label (e.g. workspace_id → { "8c1f…": "acme" }). */
  labels: Record<string, Record<string, string>>;
  rowCount: number | null;
  /** One line shown when the table is done. */
  summary: string | null;
}

export interface MigrationStep {
  index: number;
  sql: string;
  kind: StatementKind;
  table: string | null;
  status: "pending" | "running" | "done" | "failed";
  ms: number | null;
}

/** Everything the card renders. Sent whole with every progress event and saved on the tool result. */
export interface MigrationView {
  name: string;
  project: { ref: string; name: string };
  status: "checking" | "running" | "applied" | "failed";
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  tables: MigrationTable[];
  steps: MigrationStep[];
  /** Index of the statement running now. */
  current: number | null;
  dashboardUrl: string;
}

/** Status line data for supabase_schema / supabase_dry_run results. */
export interface SupabaseStatus {
  kind: "supabase-status";
  project: { ref: string; name: string };
  ok: boolean;
  text: string;
}
