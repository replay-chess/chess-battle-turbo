/**
 * Grants check (phase-13 plan §6.3, §8.3 step 8, §12.1 `check-grants` row; P13-D3). Reads the expected privileges of
 * the four runtime roles from packages/db/sql/grants.matrix.json and compares them with what ONE database grants, in
 * both directions: a missing privilege fails and an EXTRA privilege fails. Also asserts, whatever the matrix says,
 * that no runtime role owns an object in schema public (or the schema, or the database), has CREATE on schema public
 * or on the database, or carries an elevated role attribute (superuser, createdb, createrole, replication,
 * bypassrls) or a role membership (e.g. neon_superuser).
 *
 *   pnpm tsx scripts/db/check-grants.ts                               # PROD_DIRECT_URL (window step 8, after apply-roles)
 *   pnpm tsx scripts/db/check-grants.ts --url-env TEST_DATABASE_URL   # any database, by the NAME of its env variable
 *   pnpm tsx scripts/db/check-grants.ts --url-env X --write-matrix    # regenerate the matrix (loopback databases only)
 *
 * Options: --url-env <NAME> (default PROD_DIRECT_URL; the URL is read from that variable, never from argv, never
 * printed), --matrix <path> (default packages/db/sql/grants.matrix.json), --psql "<command>" (default $LAUNCH_PSQL, else
 * `psql`), --json (machine-readable findings), --write-matrix (writes the database's state as the new matrix; refused
 * unless the database is on a loopback host: the matrix is generated from a fresh local database built in the
 * production order and reviewed by hand, never taken from production), --i-am-in-the-window (the launch guard's consent
 * for a Neon host, stage B only).
 *
 * What is compared (effective privileges, i.e. what has_*_privilege answers, so PUBLIC grants and memberships count):
 *   database   CONNECT, TEMPORARY, CREATE on the current database
 *   schemas    USAGE, CREATE on public
 *   tables     every relation of schema public that no extension owns (tables, partitioned tables, views, matviews,
 *              foreign tables): SELECT INSERT UPDATE DELETE TRUNCATE REFERENCES TRIGGER
 *   columns    column-level grants only: a column privilege the role holds while it lacks the same privilege on the
 *              table (SELECT INSERT UPDATE REFERENCES)
 *   sequences  USAGE SELECT UPDATE
 *   functions  EXECUTE on every function/procedure of public no extension owns (PUBLIC's default EXECUTE counts)
 *   defaults   ALTER DEFAULT PRIVILEGES in schema public (any granting role) per object type
 *   roles      present, LOGIN, member of nothing; settings (`ALTER ROLE … SET`) exactly as listed
 * Every object of a section must be in the matrix (an unknown table is a failure: the matrix is stale) and every
 * matrix object must exist (missing).
 *
 * Safety: the launch host guard (apps/web/scripts/launch/lib/guard.ts) runs first: loopback, or a host listed in
 * LAUNCH_ALLOWED_HOSTS / BACKFILL_ALLOWED_HOSTS (+ --i-am-in-the-window for Neon). The session is read-only
 * (`default_transaction_read_only`); the script changes nothing in the database. psql gets the connection as PG*
 * variables in a minimal child environment (scripts/db/apply-roles.ts helpers).
 *
 * Exit 0 = the database matches the matrix; 1 = a mismatch or a rule failed (or the guard refused); 2 = usage/setup.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LaunchGuardError, assertDbTargetAllowed, describeDbTarget } from "../../apps/web/scripts/launch/lib/guard";
import { ROOT, pgEnvFromUrl, psqlCommand, redact, runPsql } from "./apply-roles";

export const MATRIX_FILE = "packages/db/sql/grants.matrix.json";
export const RUNTIME_ROLES = ["replay_app", "replay_realtime", "replay_worker", "replay_backup"] as const;
export type RuntimeRole = (typeof RUNTIME_ROLES)[number];

/** Letter codes per section, in display order (the matrix strings use exactly these letters in this order). */
export const PRIVILEGE_LETTERS = {
  database: [
    ["N", "CONNECT"],
    ["T", "TEMPORARY"],
    ["C", "CREATE"],
  ],
  schemas: [
    ["A", "USAGE"],
    ["C", "CREATE"],
  ],
  tables: [
    ["S", "SELECT"],
    ["I", "INSERT"],
    ["U", "UPDATE"],
    ["D", "DELETE"],
    ["T", "TRUNCATE"],
    ["R", "REFERENCES"],
    ["G", "TRIGGER"],
  ],
  columns: [
    ["S", "SELECT"],
    ["I", "INSERT"],
    ["U", "UPDATE"],
    ["R", "REFERENCES"],
  ],
  sequences: [
    ["A", "USAGE"],
    ["S", "SELECT"],
    ["U", "UPDATE"],
  ],
  functions: [["X", "EXECUTE"]],
} as const satisfies Record<string, ReadonlyArray<readonly [string, string]>>;

export type PrivSection = keyof typeof PRIVILEGE_LETTERS;
export const PRIV_SECTIONS = Object.keys(PRIVILEGE_LETTERS) as PrivSection[];
/** Default-privilege object types (pg_default_acl.defaclobjtype) and the letter set their privileges use. */
export const DEFAULT_TYPES = { tables: "tables", sequences: "sequences", functions: "functions" } as const;
export type DefaultType = keyof typeof DEFAULT_TYPES;

/** role → privilege letters (a role without privileges is omitted). */
export type Cell = Partial<Record<RuntimeRole, string>>;

export interface RoleSpec {
  login: boolean;
  memberOf: string[];
  /** `name=value` of `ALTER ROLE … SET` (cluster-wide), plus `db:name=value` for settings of the current database only. */
  settings: string[];
}

export interface GrantsMatrix {
  $comment?: string;
  legend?: Record<string, string>;
  source?: string;
  roles: Record<RuntimeRole, RoleSpec>;
  database: Cell;
  schemas: Record<string, Cell>;
  tables: Record<string, Cell>;
  columns: Record<string, Cell>;
  sequences: Record<string, Cell>;
  functions: Record<string, Cell>;
  defaults: Record<DefaultType, Cell>;
}

/** What a database grants, in the matrix's own shape, plus the hard-rule facts. */
export interface GrantsSnapshot extends GrantsMatrix {
  owned: string[];
  elevated: string[];
  missingRoles: string[];
}

export class CheckGrantsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckGrantsError";
  }
}

// ── the catalogue query ───────────────────────────────────────────────────────────────────────────────────────────

function valuesList(pairs: ReadonlyArray<readonly [string, string]>): string {
  return pairs.map(([l, p], i) => `(${i}, '${l}', '${p}')`).join(", ");
}

/**
 * One read-only psql script; every output line is `kind|object|role|value` (unaligned, `|`-separated, no header
 * because each SELECT starts with a constant kind column we filter on).
 */
export function snapshotSql(): string {
  const roles = RUNTIME_ROLES.map((r) => `'${r}'`).join(", ");
  const L = PRIVILEGE_LETTERS;
  // Inline sub-queries (a read-only session may not create even a temporary view).
  const R = `(SELECT r.rolname AS role FROM pg_roles r WHERE r.rolname IN (${roles}))`;
  const RELS = `(SELECT c.oid, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'))`;
  const FUNCS = `(SELECT f.oid, f.proname || '(' || pg_get_function_identity_arguments(f.oid) || ')' AS sig
      FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
     WHERE n.nspname = 'public'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = f.oid AND d.deptype = 'e'))`;
  return `SET default_transaction_read_only = on;
SET statement_timeout = '120s';
\\pset tuples_only on
SELECT 'snapshot', 'begin', '', '';
-- roles that do not exist
SELECT 'missing_role', x.role, '', '' FROM unnest(ARRAY[${roles}]) AS x(role) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = x.role);
-- role attributes, memberships, settings
SELECT 'role', r.rolname, '', CASE WHEN r.rolcanlogin THEN 'login' ELSE 'nologin' END FROM pg_roles r WHERE r.rolname IN (${roles});
SELECT 'elevated', r.rolname, '', concat_ws(',', CASE WHEN r.rolsuper THEN 'superuser' END, CASE WHEN r.rolcreatedb THEN 'createdb' END,
       CASE WHEN r.rolcreaterole THEN 'createrole' END, CASE WHEN r.rolreplication THEN 'replication' END, CASE WHEN r.rolbypassrls THEN 'bypassrls' END)
  FROM pg_roles r WHERE r.rolname IN (${roles}) AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls);
SELECT 'member', r.rolname, g.rolname, '' FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
 WHERE r.rolname IN (${roles});
SELECT 'setting', r.rolname, CASE WHEN s.setdatabase = 0 THEN '' ELSE 'db:' END, c
  FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) AS c
 WHERE r.rolname IN (${roles}) AND (s.setdatabase = 0 OR s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database()));
-- database and schema
SELECT 'database', 'database', p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${R} p CROSS JOIN (VALUES ${valuesList(L.database)}) t(o, l, priv)
 WHERE has_database_privilege(p.role, current_database(), t.priv) GROUP BY p.role;
SELECT 'object', 'schemas', 'public', '';
SELECT 'schemas', 'public', p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${R} p CROSS JOIN (VALUES ${valuesList(L.schemas)}) t(o, l, priv)
 WHERE has_schema_privilege(p.role, 'public', t.priv) GROUP BY p.role;
-- relations of public not owned by an extension
SELECT 'object', CASE WHEN relkind = 'S' THEN 'sequences' ELSE 'tables' END, relname, '' FROM ${RELS} x;
SELECT 'tables', c.relname, p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${RELS} c CROSS JOIN ${R} p CROSS JOIN (VALUES ${valuesList(L.tables)}) t(o, l, priv)
 WHERE c.relkind <> 'S' AND has_table_privilege(p.role, c.oid, t.priv) GROUP BY c.relname, p.role;
SELECT 'sequences', c.relname, p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${RELS} c CROSS JOIN ${R} p CROSS JOIN (VALUES ${valuesList(L.sequences)}) t(o, l, priv)
 WHERE c.relkind = 'S' AND has_sequence_privilege(p.role, c.oid, t.priv) GROUP BY c.relname, p.role;
SELECT 'columns', c.relname || '.' || a.attname, p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${RELS} c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       CROSS JOIN ${R} p CROSS JOIN (VALUES ${valuesList(L.columns)}) t(o, l, priv)
 WHERE c.relkind <> 'S' AND has_column_privilege(p.role, c.oid, a.attnum, t.priv) AND NOT has_table_privilege(p.role, c.oid, t.priv)
 GROUP BY c.relname, a.attname, p.role;
-- functions of public not owned by an extension
SELECT 'object', 'functions', sig, '' FROM ${FUNCS} x;
SELECT 'functions', f.sig, p.role, string_agg(t.l, '' ORDER BY t.o)
  FROM ${FUNCS} f CROSS JOIN ${R} p CROSS JOIN (VALUES ${valuesList(L.functions)}) t(o, l, priv)
 WHERE has_function_privilege(p.role, f.oid, t.priv) GROUP BY f.sig, p.role;
-- default privileges in schema public (or global) for the runtime roles
SELECT 'defaults', CASE d.defaclobjtype WHEN 'r' THEN 'tables' WHEN 'S' THEN 'sequences' WHEN 'f' THEN 'functions' ELSE 'other:' || d.defaclobjtype::text END,
       g.rolname, string_agg(DISTINCT a.privilege_type, ',')
  FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace, aclexplode(d.defaclacl) a JOIN pg_roles g ON g.oid = a.grantee
 WHERE (d.defaclnamespace = 0 OR n.nspname = 'public') AND g.rolname IN (${roles})
 GROUP BY 2, 3;
-- ownership by a runtime role: relations, functions, types of public, the schema, the database
SELECT 'owned', 'relation ' || c.relname, r.rolname, '' FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles r ON r.oid = c.relowner
 WHERE n.nspname = 'public' AND r.rolname IN (${roles});
SELECT 'owned', 'function ' || f.proname, r.rolname, '' FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace JOIN pg_roles r ON r.oid = f.proowner
 WHERE n.nspname = 'public' AND r.rolname IN (${roles});
SELECT 'owned', 'type ' || t.typname, r.rolname, '' FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_roles r ON r.oid = t.typowner
 WHERE n.nspname = 'public' AND r.rolname IN (${roles});
SELECT 'owned', 'schema public', r.rolname, '' FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE n.nspname = 'public' AND r.rolname IN (${roles});
SELECT 'owned', 'database ' || d.datname, r.rolname, '' FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
 WHERE d.datname = current_database() AND r.rolname IN (${roles});
SELECT 'snapshot', 'end', '', '';
`;
}

const DEFAULT_PRIV_LETTER: Record<DefaultType, Record<string, string>> = {
  tables: Object.fromEntries(PRIVILEGE_LETTERS.tables.map(([l, p]) => [p, l])),
  sequences: Object.fromEntries(PRIVILEGE_LETTERS.sequences.map(([l, p]) => [p, l])),
  functions: Object.fromEntries(PRIVILEGE_LETTERS.functions.map(([l, p]) => [p, l])),
};

function letterOrder(section: PrivSection | DefaultType): string {
  return PRIVILEGE_LETTERS[section].map(([l]) => l).join("");
}

/** Sorts the letters of `privs` into the section's canonical order. */
export function canonicalLetters(section: PrivSection, privs: string): string {
  const order = letterOrder(section);
  return [...new Set(privs.split(""))].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join("");
}

function emptyMatrix(): GrantsSnapshot {
  const roles = Object.fromEntries(RUNTIME_ROLES.map((r) => [r, { login: false, memberOf: [], settings: [] }])) as unknown as Record<RuntimeRole, RoleSpec>;
  return {
    roles,
    database: {},
    schemas: {},
    tables: {},
    columns: {},
    sequences: {},
    functions: {},
    defaults: { tables: {}, sequences: {}, functions: {} },
    owned: [],
    elevated: [],
    missingRoles: [],
  };
}

function isRole(r: string): r is RuntimeRole {
  return (RUNTIME_ROLES as readonly string[]).includes(r);
}

/** Parses the snapshot script's output (throws when the begin/end markers are missing: a partial run). */
export function parseSnapshot(stdout: string): GrantsSnapshot {
  const s = emptyMatrix();
  let begun = false;
  let ended = false;
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split("|");
    if (parts.length !== 4) continue;
    const [kind, object, role, value] = parts as [string, string, string, string];
    switch (kind) {
      case "snapshot":
        if (object === "begin") begun = true;
        if (object === "end") ended = true;
        break;
      case "missing_role":
        s.missingRoles.push(object);
        break;
      case "role":
        if (isRole(object)) s.roles[object].login = value === "login";
        break;
      case "elevated":
        s.elevated.push(`${object}: ${value}`);
        break;
      case "member":
        if (isRole(object)) s.roles[object].memberOf.push(role);
        break;
      case "setting":
        if (isRole(object)) s.roles[object].settings.push(`${role}${value}`);
        break;
      case "database":
        if (isRole(role)) s.database[role] = canonicalLetters("database", value);
        break;
      case "object": {
        const section = object as "schemas" | "tables" | "sequences" | "functions";
        s[section][role] ??= {};
        break;
      }
      case "schemas":
      case "tables":
      case "sequences":
      case "functions":
      case "columns":
        if (!isRole(role)) break;
        (s[kind][object] ??= {})[role] = canonicalLetters(kind, value);
        break;
      case "defaults": {
        if (!isRole(role)) break;
        if (!(object in DEFAULT_TYPES)) {
          s.elevated.push(`${role}: default privileges on object type ${object.replace(/^other:/, "")}`);
          break;
        }
        const t = object as DefaultType;
        const letters = value
          .split(",")
          .map((p) => DEFAULT_PRIV_LETTER[t][p] ?? "?")
          .join("");
        s.defaults[t][role] = canonicalLetters(t, letters);
        break;
      }
      case "owned":
        s.owned.push(`${object} is owned by ${role}`);
        break;
      default:
        break;
    }
  }
  if (!begun || !ended) throw new CheckGrantsError("the catalogue query did not complete (no begin/end marker in its output)");
  for (const r of RUNTIME_ROLES) {
    s.roles[r].memberOf.sort();
    s.roles[r].settings.sort();
  }
  return s;
}

// ── comparison ────────────────────────────────────────────────────────────────────────────────────────────────────

export type FindingKind = "missing" | "extra" | "unknown-object" | "missing-object" | "rule";

export interface Finding {
  kind: FindingKind;
  section: string;
  object: string;
  role?: string;
  message: string;
}

function diffLetters(expected: string, actual: string): { missing: string; extra: string } {
  return {
    missing: [...expected].filter((l) => !actual.includes(l)).join(""),
    extra: [...actual].filter((l) => !expected.includes(l)).join(""),
  };
}

function names(section: string, letters: string): string {
  const table = (PRIVILEGE_LETTERS as Record<string, ReadonlyArray<readonly [string, string]>>)[section] ?? PRIVILEGE_LETTERS.tables;
  return [...letters].map((l) => table.find(([x]) => x === l)?.[1] ?? l).join(", ");
}

function compareCell(section: string, object: string, expected: Cell, actual: Cell, out: Finding[]): void {
  for (const role of RUNTIME_ROLES) {
    const e = expected[role] ?? "";
    const a = actual[role] ?? "";
    if (e === a) continue;
    const d = diffLetters(e, a);
    if (d.missing) out.push({ kind: "missing", section, object, role, message: `${role} lacks ${names(section, d.missing)} (expected ${e || "nothing"}, has ${a || "nothing"})` });
    if (d.extra) out.push({ kind: "extra", section, object, role, message: `${role} has EXTRA ${names(section, d.extra)} (expected ${e || "nothing"}, has ${a || "nothing"})` });
  }
}

/** Every difference between the matrix and a snapshot, plus the hard rules (ownership, CREATE, attributes). */
export function compareGrants(matrix: GrantsMatrix, snap: GrantsSnapshot): Finding[] {
  const out: Finding[] = [];
  for (const r of snap.missingRoles) out.push({ kind: "rule", section: "roles", object: r, role: r, message: `role ${r} does not exist` });
  for (const e of snap.elevated) out.push({ kind: "rule", section: "roles", object: e.split(":")[0]!, message: `elevated attribute or grant: ${e}` });
  for (const o of snap.owned) out.push({ kind: "rule", section: "ownership", object: o, message: `${o} (a runtime role must own nothing)` });
  for (const role of RUNTIME_ROLES) {
    if ((snap.schemas.public?.[role] ?? "").includes("C")) out.push({ kind: "rule", section: "schemas", object: "public", role, message: `${role} has CREATE on schema public` });
    if ((snap.database[role] ?? "").includes("C")) out.push({ kind: "rule", section: "database", object: "database", role, message: `${role} has CREATE on the database` });
    if (snap.missingRoles.includes(role)) continue;
    const want = matrix.roles?.[role];
    const have = snap.roles[role];
    if (!want) {
      out.push({ kind: "missing-object", section: "roles", object: role, message: `the matrix has no entry for role ${role}` });
      continue;
    }
    if (want.login !== have.login) out.push({ kind: "rule", section: "roles", object: role, role, message: `${role} ${have.login ? "can" : "cannot"} log in (expected ${want.login ? "LOGIN" : "NOLOGIN"})` });
    for (const g of have.memberOf) if (!want.memberOf.includes(g)) out.push({ kind: "extra", section: "roles", object: role, role, message: `${role} is a member of ${g}` });
    for (const g of want.memberOf) if (!have.memberOf.includes(g)) out.push({ kind: "missing", section: "roles", object: role, role, message: `${role} is not a member of ${g}` });
    for (const st of have.settings) if (!want.settings.includes(st)) out.push({ kind: "extra", section: "settings", object: role, role, message: `${role} has setting ${st} (not in the matrix)` });
    for (const st of want.settings) if (!have.settings.includes(st)) out.push({ kind: "missing", section: "settings", object: role, role, message: `${role} lacks setting ${st}` });
  }
  compareCell("database", "database", matrix.database ?? {}, snap.database, out);
  for (const section of ["schemas", "tables", "sequences", "functions"] as const) {
    const want = matrix[section] ?? {};
    const have = snap[section];
    for (const obj of Object.keys(have).sort()) {
      if (!(obj in want)) {
        out.push({ kind: "unknown-object", section, object: obj, message: `${section.replace(/s$/, "")} ${obj} is not in the matrix (a new object: regenerate the matrix and review it)` });
        continue;
      }
      compareCell(section, obj, want[obj]!, have[obj]!, out);
    }
    for (const obj of Object.keys(want).sort()) {
      if (!(obj in have)) out.push({ kind: "missing-object", section, object: obj, message: `${section.replace(/s$/, "")} ${obj} does not exist in the database` });
    }
  }
  // columns: only column-level grants are listed, so a column absent from the matrix simply expects nothing.
  const colWant = matrix.columns ?? {};
  for (const obj of [...new Set([...Object.keys(colWant), ...Object.keys(snap.columns)])].sort()) {
    const table = obj.split(".")[0]!;
    if (!(table in snap.tables) && obj in colWant) {
      out.push({ kind: "missing-object", section: "columns", object: obj, message: `column ${obj}: its table does not exist` });
      continue;
    }
    compareCell("columns", obj, colWant[obj] ?? {}, snap.columns[obj] ?? {}, out);
  }
  for (const t of Object.keys(DEFAULT_TYPES) as DefaultType[]) {
    compareCell(`defaults.${t}`, `default privileges on ${t}`, matrix.defaults?.[t] ?? {}, snap.defaults[t], out);
  }
  return out;
}

// ── matrix file ───────────────────────────────────────────────────────────────────────────────────────────────────

export const MATRIX_COMMENT =
  "Expected privileges of the four runtime roles on the production database after the window's role set (phase-13 plan §6.3, §8.3 step 8; P13-D3). " +
  "Checked by `pnpm tsx scripts/db/check-grants.ts --url-env <NAME>` in BOTH directions: a missing privilege fails and an extra privilege fails. " +
  "Generated with `check-grants.ts --write-matrix` from a fresh local database built in the production order (empty database -> apply-roles --stage t-3d -> prisma migrate deploy -> apply-roles --stage post-migrate), then reviewed by hand; never generated from production. " +
  "Regenerate and review the diff whenever a migration adds a table, column grant, sequence or function, or a role file changes (Phase 12's merge does). " +
  "A role absent from a cell holds nothing on that object. `columns` lists only column-level grants (a column privilege without the same table privilege). " +
  "Effective privileges count (PUBLIC grants included): EXECUTE on functions is PUBLIC's default unless a migration revokes it.";

export const MATRIX_LEGEND: Record<string, string> = {
  database: "N CONNECT, T TEMPORARY, C CREATE",
  schemas: "A USAGE, C CREATE",
  tables: "S SELECT, I INSERT, U UPDATE, D DELETE, T TRUNCATE, R REFERENCES, G TRIGGER",
  columns: "S SELECT, I INSERT, U UPDATE, R REFERENCES (column-level grants only)",
  sequences: "A USAGE, S SELECT, U UPDATE",
  functions: "X EXECUTE",
  defaults: "ALTER DEFAULT PRIVILEGES in schema public, letters of the object type's section",
};

function sortedRecord<T>(rec: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(rec).sort().map((k) => [k, rec[k]!]));
}
function sortedCell(c: Cell): Cell {
  const out: Cell = {};
  for (const r of RUNTIME_ROLES) if (c[r]) out[r] = c[r];
  return out;
}

/**
 * The matrix as reviewable JSON: one line per object (`"users": {"replay_app": "SIUD", …}`), sections in a fixed order,
 * so a regenerated matrix diffs line by line.
 */
export function formatMatrix(m: GrantsMatrix): string {
  const inline = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
    if (v && typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(", ")}}`;
    return JSON.stringify(v);
  };
  const block = (rec: Record<string, unknown>) => {
    const keys = Object.keys(rec);
    if (keys.length === 0) return "{}";
    return `{\n${keys.map((k) => `    ${JSON.stringify(k)}: ${inline(rec[k])}`).join(",\n")}\n  }`;
  };
  const parts: string[] = [];
  if (m.$comment) parts.push(`  "$comment": ${JSON.stringify(m.$comment)}`);
  if (m.legend) parts.push(`  "legend": ${block(m.legend)}`);
  if (m.source !== undefined) parts.push(`  "source": ${JSON.stringify(m.source)}`);
  parts.push(`  "roles": ${block(m.roles)}`);
  parts.push(`  "database": ${inline(m.database)}`);
  for (const s of ["schemas", "tables", "columns", "sequences", "functions"] as const) parts.push(`  ${JSON.stringify(s)}: ${block(m[s])}`);
  parts.push(`  "defaults": ${block(m.defaults)}`);
  return `{\n${parts.join(",\n")}\n}\n`;
}

/** The snapshot as a matrix file (stable key order, cells in role order). */
export function matrixFromSnapshot(s: GrantsSnapshot, source: string): GrantsMatrix {
  const cells = (rec: Record<string, Cell>) => sortedRecord(Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, sortedCell(v)])));
  return {
    $comment: MATRIX_COMMENT,
    legend: MATRIX_LEGEND,
    source,
    roles: Object.fromEntries(RUNTIME_ROLES.map((r) => [r, s.roles[r]])) as Record<RuntimeRole, RoleSpec>,
    database: sortedCell(s.database),
    schemas: cells(s.schemas),
    tables: cells(s.tables),
    columns: cells(s.columns),
    sequences: cells(s.sequences),
    functions: cells(s.functions),
    defaults: { tables: sortedCell(s.defaults.tables), sequences: sortedCell(s.defaults.sequences), functions: sortedCell(s.defaults.functions) },
  };
}

/** Reads and shape-checks the matrix file (throws CheckGrantsError naming the problem). */
export function readMatrix(file: string): GrantsMatrix {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new CheckGrantsError(`cannot read the matrix ${path.relative(ROOT, file)}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const m = raw as Partial<GrantsMatrix>;
  const problems: string[] = [];
  const isObj = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(m.roles)) problems.push("roles");
  for (const k of ["database", "schemas", "tables", "columns", "sequences", "functions", "defaults"] as const) if (!isObj(m[k])) problems.push(k);
  const checkCell = (section: string, obj: string, cell: unknown) => {
    if (!isObj(cell)) return problems.push(`${section}.${obj}`);
    for (const [role, letters] of Object.entries(cell as Record<string, unknown>)) {
      if (!isRole(role)) problems.push(`${section}.${obj}: unknown role ${role}`);
      const sec = section.startsWith("defaults.") ? (section.slice(9) as PrivSection) : (section as PrivSection);
      const allowed = letterOrder(sec in PRIVILEGE_LETTERS ? sec : "tables");
      if (typeof letters !== "string" || letters === "" || [...letters].some((l) => !allowed.includes(l))) problems.push(`${section}.${obj}.${role}: bad letters`);
    }
  };
  if (problems.length === 0) {
    checkCell("database", "database", m.database);
    for (const s of ["schemas", "tables", "columns", "sequences", "functions"] as const) {
      for (const [obj, cell] of Object.entries(m[s]!)) checkCell(s, obj, cell);
    }
    for (const t of Object.keys(DEFAULT_TYPES)) checkCell(`defaults.${t}`, t, (m.defaults as Record<string, unknown>)[t] ?? {});
    for (const r of RUNTIME_ROLES) {
      const spec = (m.roles as Record<string, RoleSpec | undefined>)[r];
      if (!spec || typeof spec.login !== "boolean" || !Array.isArray(spec.memberOf) || !Array.isArray(spec.settings)) problems.push(`roles.${r}`);
    }
  }
  if (problems.length > 0) throw new CheckGrantsError(`the matrix ${path.relative(ROOT, file)} is malformed: ${problems.slice(0, 10).join("; ")}`);
  return m as GrantsMatrix;
}

// ── running ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Runs the catalogue query against `url` (already guarded) and parses it. */
export function snapshotDatabase(url: string, psql: readonly string[]): GrantsSnapshot {
  const r = runPsql(psql, snapshotSql(), { ...pgEnvFromUrl(url), PGAPPNAME: "replay-check-grants" });
  if (r.status !== 0) throw new CheckGrantsError(`the catalogue query failed (psql exit ${r.status}): ${redact(r.stderr.trim()).split("\n").slice(0, 5).join(" | ")}`);
  return parseSnapshot(r.stdout);
}

interface Args {
  urlEnv: string;
  matrix: string;
  psql?: string;
  json: boolean;
  write: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { urlEnv: "PROD_DIRECT_URL", matrix: path.join(ROOT, MATRIX_FILE), json: false, write: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new CheckGrantsError(`${k} needs a value`);
      return v;
    };
    if (k === "--url-env") {
      a.urlEnv = value();
      if (!/^[A-Z][A-Z0-9_]*$/.test(a.urlEnv)) throw new CheckGrantsError("--url-env takes the NAME of an environment variable");
    } else if (k === "--matrix") a.matrix = path.resolve(value());
    else if (k === "--psql") a.psql = value();
    else if (k === "--json") a.json = true;
    else if (k === "--write-matrix") a.write = true;
    else if (k === "--i-am-in-the-window") continue;
    else throw new CheckGrantsError(`unknown argument ${k}`);
  }
  return a;
}

export interface CheckGrantsResult {
  ok: boolean;
  target: string;
  findings: Finding[];
  counts: { tables: number; columns: number; sequences: number; functions: number };
}

/** Library entry (preflight, tests): guard → snapshot → compare. Never prints the URL. */
export function checkGrants(opts: { url: string; matrixFile?: string; psql?: readonly string[]; env?: Record<string, string | undefined>; argv?: readonly string[]; label?: string }): CheckGrantsResult {
  assertDbTargetAllowed(opts.url, { env: opts.env, argv: opts.argv, label: opts.label });
  const matrix = readMatrix(opts.matrixFile ?? path.join(ROOT, MATRIX_FILE));
  const snap = snapshotDatabase(opts.url, opts.psql ?? psqlCommand(undefined, opts.env));
  const findings = compareGrants(matrix, snap);
  return {
    ok: findings.length === 0,
    target: describeDbTarget(opts.url, opts.label),
    findings,
    counts: { tables: Object.keys(snap.tables).length, columns: Object.keys(snap.columns).length, sequences: Object.keys(snap.sequences).length, functions: Object.keys(snap.functions).length },
  };
}

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s), env: Record<string, string | undefined> = process.env): Promise<number> {
  let a: Args;
  try {
    a = parseArgs(argv);
  } catch (err) {
    log(`check-grants: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const url = env[a.urlEnv];
  if (!url) {
    log(`check-grants: ${a.urlEnv} is not set`);
    return 2;
  }
  try {
    const guard = assertDbTargetAllowed(url, { env, argv, label: a.urlEnv });
    const psql = psqlCommand(a.psql, env);
    if (a.write) {
      if (guard.kind !== "loopback") throw new CheckGrantsError("--write-matrix is refused on a non-loopback database: generate the matrix from a fresh local database, review it, commit it");
      const snap = snapshotDatabase(url, psql);
      const hard = compareGrants(matrixFromSnapshot(snap, ""), snap).filter((f) => f.kind === "rule");
      if (hard.length > 0) throw new CheckGrantsError(`refusing to write a matrix from a database that breaks a hard rule:\n  ${hard.map((f) => f.message).join("\n  ")}`);
      const source = `fresh local database ${describeDbTarget(url, a.urlEnv)} on ${new Date().toISOString().slice(0, 10)}; reviewed by hand (phase13 hand-back P13-D3)`;
      writeFileSync(a.matrix, formatMatrix(matrixFromSnapshot(snap, source)));
      log(`check-grants: wrote ${path.relative(ROOT, a.matrix)} (${Object.keys(snap.tables).length} relations, ${Object.keys(snap.columns).length} column grants, ${Object.keys(snap.sequences).length} sequences, ${Object.keys(snap.functions).length} functions); review the diff before committing`);
      return 0;
    }
    const r = checkGrants({ url, matrixFile: a.matrix, psql, env, argv, label: a.urlEnv });
    if (a.json) {
      log(JSON.stringify({ ok: r.ok, target: r.target, counts: r.counts, findings: r.findings }, null, 2));
      return r.ok ? 0 : 1;
    }
    log(`check-grants: ${r.target} against ${path.relative(ROOT, a.matrix)} (${r.counts.tables} relations, ${r.counts.columns} column grants, ${r.counts.sequences} sequences, ${r.counts.functions} functions)`);
    for (const f of r.findings) log(`FAIL ${f.kind.padEnd(14)} ${f.section.padEnd(17)} ${f.object}: ${f.message}`);
    log(r.ok ? "check-grants: ok (no missing, no extra privilege; no runtime role owns an object or has CREATE)" : `check-grants: ${r.findings.length} finding(s)`);
    return r.ok ? 0 : 1;
  } catch (err) {
    if (err instanceof LaunchGuardError || err instanceof CheckGrantsError) {
      log(`check-grants: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(redact(err instanceof Error ? (err.stack ?? err.message) : String(err)));
      process.exit(1);
    },
  );
}
