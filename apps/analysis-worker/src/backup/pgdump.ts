// The backup pipeline (phase-13 plan §8.6, D9; interface check N29, N30, R11): one `pg_dump` of the whole database,
// checked, encrypted and stored in R2 without ever touching the disk.
//
//   pg_dump --format=custom --compress=6 --no-owner --no-privileges        (nice 19, ionice -c3 where available)
//     │  connection from BACKUP_DATABASE_URL as PG* variables in a minimal child env (never on argv, never logged)
//     ├─tee─► pg_restore --list   → TOC entries; one TABLE DATA entry required per table of the public schema
//     └─────► age (npm age-encryption, streaming, to BACKUP_AGE_RECIPIENT) → sha256 + bytes (in-stream)
//               → R2 multipart upload to <prefix>/tmp/<jobId>-<attempt>.dump.age
//   the end of the stream waits for pg_dump's exit code and the TOC check: on any failure the upload is aborted
//   (AbortMultipartUpload; a body under one part is never sent), so nothing partial is stored;
//   CopyObject tmp → <prefix>/daily/<day>.dump.age with the metadata (sha256, plain-bytes, cipher-bytes, toc-entries,
//   table-count, schema-head, pg-dump-version, job-id, created-at), then the tmp object is deleted;
//   Sundays (UTC): CopyObject daily → <prefix>/weekly/<YYYY>-W<ww>.dump.age (ISO week);
//   retention: list <prefix>/, delete daily > 14 d, weekly > 28 d and stale tmp objects, unless the shrink guard holds
//   (today's plain size < 70 % of the previous copy's): then nothing is deleted and the run is `suspectShrink`;
//   `backupsTotalBytes` = everything left under <prefix>/.
//
// Why a tmp key: the metadata (sha256) is known only after the last byte, and R2's bucket lock (D9) forbids
// overwriting a daily or weekly object, so the object cannot be rewritten in place with its metadata; a copy is a new
// object. A retry whose earlier attempt already copied the day's object reuses that object (same job id in its
// metadata) instead of dumping again.
//
// The table list comes from the database's own catalogue at dump time (one connection as replay_backup, which also
// reads the schema head from `_prisma_migrations` and the database size), so a table added by a later migration is
// required without a code change. Errors carry a stage and our own message, never a URL, a key or pg_dump's stderr
// (that goes to the log only, cut to its last lines).
import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { CopyObjectCommand, HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import type { BackupSettings } from "../config/env";
import type { Logger } from "../obs/log";
import { deleteEach, deleteObject, listObjects, r2Client, R2Error } from "../r2/client";
import { uploadStream } from "../r2/multipart";
import {
  dailyKey,
  isWeeklyDay,
  manualKey,
  previousCopy,
  selectRetention,
  tmpKey,
  weeklyKey,
  type BackupObject,
} from "./keys";

/** The job's budget (§7.6: ≤ 10 min); past it the attempt fails as `timeout` and retries. */
export const BACKUP_TIMEOUT_MS = 10 * 60_000;
/**
 * pg_dump's flags (§8.6), plus `--schema=public`: every Replay table lives in `public`, replay_backup is granted
 * exactly that schema, and a schema someone else adds (a provider's, a test's private copy) must not fail the nightly
 * dump with "permission denied for schema". Extensions are recreated from DB/sql/production/extensions.sql before a
 * restore (docs/runbooks/restore-from-backup.md). The connection comes from the PG* variables.
 */
export const PG_DUMP_FLAGS = ["--format=custom", "--compress=6", "--no-owner", "--no-privileges", "--schema=public"] as const;
/** The object content type. */
export const BACKUP_CONTENT_TYPE = "application/octet-stream";
/** Lines of a child's stderr kept for the log. */
const STDERR_TAIL_LINES = 12;

export type BackupStage = "catalogue" | "version" | "dump" | "toc" | "encrypt" | "upload" | "copy" | "weekly" | "retention";

/** A failed stage, described without anything secret. */
export class BackupStageError extends Error {
  constructor(
    readonly stage: BackupStage,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(`backup ${stage}: ${message}`, options);
    this.name = "BackupStageError";
  }
}

export type ConfiguredBackup = BackupSettings & {
  databaseUrl: string;
  ageRecipient: string;
  r2: NonNullable<BackupSettings["r2"]>;
};

// ── child processes ───────────────────────────────────────────────────────────────────────────────────────────

/** The child processes' base environment: nothing of the worker's own (its secrets) but what a CLI needs to run. */
const PASS_THROUGH = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"] as const;

export function baseChildEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of PASS_THROUGH) {
    const v = env[name];
    if (v) out[name] = v;
  }
  return out;
}

/** libpq variables of a postgres:// URL (the password never reaches argv or a log line). */
export function pgEnvFromUrl(url: string): Record<string, string> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new BackupStageError("catalogue", "BACKUP_DATABASE_URL does not parse");
  }
  const env: Record<string, string> = {
    PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres",
    PGAPPNAME: "replay-backup",
    PGCONNECT_TIMEOUT: "15",
    ...(u.password ? { PGPASSWORD: decodeURIComponent(u.password) } : {}),
  };
  const params: Record<string, string> = {
    sslmode: "PGSSLMODE",
    options: "PGOPTIONS",
    channel_binding: "PGCHANNELBINDING",
    sslrootcert: "PGSSLROOTCERT",
  };
  for (const [param, name] of Object.entries(params)) {
    const v = u.searchParams.get(param);
    if (v) env[name] = v;
  }
  return env;
}

/** Whether an executable named `bin` is on PATH. */
// PATH is the process's own search path, not a build input turbo should hash.
// eslint-disable-next-line turbo/no-undeclared-env-vars
export function onPath(bin: string, path: string | undefined = process.env.PATH): boolean {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, bin), constants.X_OK);
      return true;
    } catch {
      // not here
    }
  }
  return false;
}

/** `nice -n 19` and `ionice -c3` in front of a command, each only when the binary exists (§7.6 budget). */
export function lowPriorityPrefix(has: (bin: string) => boolean = (b) => onPath(b)): string[] {
  return [...(has("nice") ? ["nice", "-n", "19"] : []), ...(has("ionice") ? ["ionice", "-c3"] : [])];
}

interface Child {
  proc: ChildProcess;
  /** Resolves with the exit code (null when killed by a signal). */
  exited: Promise<number | null>;
  stderrTail(): string;
}

function startChild(argv: readonly string[], env: Record<string, string>, stdin: "ignore" | "pipe"): Child {
  const [cmd, ...args] = argv;
  if (!cmd) throw new Error("empty command");
  const stdio: StdioOptions = [stdin, "pipe", "pipe"];
  // a minimal env on purpose (a web build's ProcessEnv typing would demand NODE_ENV)
  const proc: ChildProcess = spawn(cmd, args, { env: env as NodeJS.ProcessEnv, stdio });
  const err: string[] = [];
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (s: string) => {
    err.push(s);
    if (err.length > 64) err.splice(0, err.length - 64);
  });
  const exited = new Promise<number | null>((resolve) => {
    proc.once("error", () => resolve(127));
    proc.once("close", (code: number | null) => resolve(code));
  });
  return {
    proc,
    exited,
    stderrTail: () => err.join("").split("\n").filter(Boolean).slice(-STDERR_TAIL_LINES).join("\n"),
  };
}

function kill(child: Child | null): void {
  if (child && child.proc.exitCode === null && child.proc.signalCode === null) child.proc.kill("SIGTERM");
}

/**
 * The command up to the pg_dump binary itself (a wrapper's extra pg_dump flags dropped): PostgreSQL's tools honour
 * `--version` only as their first argument.
 */
export function versionArgv(cmd: readonly string[]): string[] {
  let at = -1;
  cmd.forEach((a, i) => {
    if (/(^|\/)pg_dump(\.exe)?$/.test(a)) at = i;
  });
  return [...(at >= 0 ? cmd.slice(0, at + 1) : cmd), "--version"];
}

/** `pg_dump --version` through the configured command (the metadata's `pg-dump-version`). */
export async function pgDumpVersion(cmd: readonly string[], env: Record<string, string>): Promise<string> {
  const child = startChild(versionArgv(cmd), env, "ignore");
  let out = "";
  child.proc.stdout?.setEncoding("utf8");
  child.proc.stdout?.on("data", (s: string) => (out += s));
  const code = await child.exited;
  const line = out.split("\n")[0]?.trim() ?? "";
  if (code !== 0 || !/pg_dump/i.test(line)) throw new BackupStageError("version", `pg_dump --version exited ${String(code)}`);
  return line.slice(0, 120);
}

// ── the catalogue and the TOC ─────────────────────────────────────────────────────────────────────────────────

export interface Catalogue {
  /** Ordinary tables of the public schema (not extension-owned): each needs a TABLE DATA entry. */
  tables: string[];
  /** The newest finished, not rolled back migration (null when `_prisma_migrations` is absent). */
  schemaHead: string | null;
  dbBytes: number;
}

export const CATALOGUE_SQL = `SELECT
  (SELECT COALESCE(json_agg(c.relname ORDER BY c.relname), '[]'::json)
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')) AS tables,
  to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations,
  pg_database_size(current_database())::text AS db_bytes`;

/** The schema head (as health's schema_head(): newest finished, not rolled back migration by name). */
export const SCHEMA_HEAD_SQL = `SELECT migration_name AS head FROM public._prisma_migrations
 WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`;

/** As the backup role: the tables to require, the schema head and the database size (one connection). */
export async function readCatalogue(url: string): Promise<Catalogue> {
  const client = new pg.Client({ connectionString: url, application_name: "replay-backup", connectionTimeoutMillis: 15_000 });
  try {
    await client.connect();
    const { rows } = await client.query<{ tables: string[]; has_migrations: boolean; db_bytes: string }>(CATALOGUE_SQL);
    const row = rows[0];
    if (!row) throw new Error("no row");
    const head = row.has_migrations ? ((await client.query<{ head: string }>(SCHEMA_HEAD_SQL)).rows[0]?.head ?? null) : null;
    return { tables: row.tables, schemaHead: head, dbBytes: Number(row.db_bytes) };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    throw new BackupStageError("catalogue", `the catalogue read failed${typeof code === "string" ? ` (${code})` : ""}`, { cause: error });
  } finally {
    await client.end().catch(() => undefined);
  }
}

export interface Toc {
  /** Archive entries (the non-comment lines of `pg_restore --list`). */
  entries: number;
  /** `schema.table` of every TABLE DATA entry. */
  tableData: Set<string>;
}

/** Parses `pg_restore --list` output (`3478; 0 16386 TABLE DATA public users owner`). */
export function parseToc(text: string): Toc {
  let entries = 0;
  const tableData = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    entries++;
    const m = /^\d+;\s+\d+\s+\d+\s+TABLE DATA\s+(\S+)\s+(\S+)/.exec(line);
    if (m) tableData.add(`${m[1]}.${m[2]}`);
  }
  return { entries, tableData };
}

/** The public tables without a TABLE DATA entry (empty = the TOC is complete). */
export function missingTables(toc: Toc, tables: readonly string[]): string[] {
  return tables.filter((t) => !toc.tableData.has(`public.${t}`));
}

// ── the stream ────────────────────────────────────────────────────────────────────────────────────────────────

export interface DumpUploadResult {
  plainBytes: number;
  cipherBytes: number;
  sha256: string;
  tocEntries: number;
  parts: number;
}

export interface DumpUploadInput {
  settings: ConfiguredBackup;
  client: S3Client;
  key: string;
  tables: readonly string[];
  signal: AbortSignal;
  log: Logger;
  /** Default `lowPriorityPrefix()`. */
  prefixArgv?: string[];
  childEnv?: Record<string, string>;
  /** Default 8 MB (r2/multipart.ts); tests use 5 MB, S3's minimum, to force a multipart upload. */
  partBytes?: number;
}

/** Streams pg_dump → (TOC check, age → sha256) → the R2 upload of `key`; the upload completes only if every check passed. */
export async function dumpEncryptUpload(input: DumpUploadInput): Promise<DumpUploadResult> {
  const { settings, log } = input;
  const env = { ...(input.childEnv ?? baseChildEnv()), ...pgEnvFromUrl(settings.databaseUrl) };
  const restoreEnv = input.childEnv ?? baseChildEnv();
  const prefix = input.prefixArgv ?? lowPriorityPrefix();
  let dump: Child | null = null;
  let restore: Child | null = null;
  try {
    dump = startChild([...prefix, ...settings.pgDumpCmd, ...PG_DUMP_FLAGS], env, "ignore");
    restore = startChild([...settings.pgRestoreCmd, "--list"], restoreEnv, "pipe");
    const dumpChild = dump;
    const restoreChild = restore;
    let tocText = "";
    restoreChild.proc.stdout?.setEncoding("utf8");
    restoreChild.proc.stdout?.on("data", (s: string) => (tocText += s));

    // ── tee: every plain chunk also goes to pg_restore --list (it may stop reading after the TOC: EPIPE is fine) ──
    let plainBytes = 0;
    const restoreIn = restoreChild.proc.stdin!;
    let restoreOpen = true;
    restoreIn.on("error", () => {
      restoreOpen = false;
    });
    restoreChild.proc.once("close", () => {
      restoreOpen = false;
    });
    const tee = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        plainBytes += chunk.length;
        if (!restoreOpen || restoreIn.destroyed || restoreIn.writableEnded) return cb(null, chunk);
        if (restoreIn.write(chunk)) return cb(null, chunk);
        let done = false;
        const go = () => {
          if (done) return;
          done = true;
          restoreIn.off("drain", go);
          restoreChild.proc.off("close", go);
          cb(null, chunk);
        };
        restoreIn.once("drain", go);
        restoreChild.proc.once("close", go);
      },
      flush(cb) {
        if (restoreOpen && !restoreIn.writableEnded) restoreIn.end();
        cb();
      },
    });

    // ── the checks the end of the encrypted stream waits for ──
    const verdict = (async (): Promise<number> => {
      const [dumpCode, restoreCode] = await Promise.all([dumpChild.exited, restoreChild.exited]);
      if (dumpCode !== 0) {
        log.error("pg_dump failed", { code: dumpCode, stderr: dumpChild.stderrTail() });
        throw new BackupStageError("dump", `pg_dump exited ${String(dumpCode)}`);
      }
      if (restoreCode !== 0) {
        log.error("pg_restore --list failed", { code: restoreCode, stderr: restoreChild.stderrTail() });
        throw new BackupStageError("toc", `pg_restore --list exited ${String(restoreCode)}`);
      }
      const toc = parseToc(tocText);
      const missing = missingTables(toc, input.tables);
      if (missing.length > 0 || input.tables.length === 0) {
        log.error("the dump's TOC is short", { missing: missing.slice(0, 20), tables: input.tables.length, entries: toc.entries });
        throw new BackupStageError("toc", `${missing.length} of ${input.tables.length} tables have no TABLE DATA entry`);
      }
      return toc.entries;
    })();
    verdict.catch(() => undefined); // observed below (the stream's flush, then the await after the upload)

    const { Encrypter } = await import("age-encryption");
    const encrypter = new Encrypter();
    try {
      encrypter.addRecipient(settings.ageRecipient);
    } catch (error) {
      throw new BackupStageError("encrypt", "BACKUP_AGE_RECIPIENT is not a usable age recipient", { cause: error });
    }
    const plain = dumpChild.proc.stdout!.pipe(tee);
    dumpChild.proc.stdout!.on("error", (e) => tee.destroy(e));
    const cipherWeb = await encrypter.encrypt(Readable.toWeb(plain) as unknown as ReadableStream<Uint8Array>);
    const cipher = Readable.fromWeb(cipherWeb as unknown as WebReadableStream<Uint8Array>);

    const hash = createHash("sha256");
    let cipherBytes = 0;
    const sealed = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        cipherBytes += chunk.length;
        cb(null, chunk);
      },
      flush(cb) {
        // The last bytes are held until pg_dump has exited 0 and the TOC is complete: on any failure the upload fails
        // and lib-storage aborts the multipart upload (or never sends a body under one part).
        verdict.then(
          () => cb(),
          (error: unknown) => cb(error instanceof Error ? error : new Error(String(error))),
        );
      },
    });
    cipher.on("error", (e) => sealed.destroy(e));
    cipher.pipe(sealed);

    let parts: number;
    try {
      ({ parts } = await uploadStream(input.client, {
        bucket: settings.r2.bucket,
        key: input.key,
        body: sealed,
        contentType: BACKUP_CONTENT_TYPE,
        signal: input.signal,
        ...(input.partBytes ? { partBytes: input.partBytes } : {}),
      }));
    } catch (error) {
      if (error instanceof BackupStageError) throw error;
      if (input.signal.aborted) throw error;
      throw new BackupStageError("upload", error instanceof R2Error ? error.message : "the upload failed", { cause: error });
    }
    const tocEntries = await verdict;
    return { plainBytes, cipherBytes, sha256: hash.digest("hex"), tocEntries, parts };
  } finally {
    kill(dump);
    kill(restore);
  }
}

// ── R2 helpers (the backup bucket) ────────────────────────────────────────────────────────────────────────────

export interface ObjectHead {
  size: number;
  metadata: Record<string, string>;
}

/** HeadObject; null when the key does not exist. */
export async function headObject(client: S3Client, bucket: string, key: string, signal?: AbortSignal): Promise<ObjectHead | null> {
  try {
    const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), signal ? { abortSignal: signal } : {});
    return { size: Number(out.ContentLength ?? 0), metadata: out.Metadata ?? {} };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
    if (status === 404) return null;
    throw new R2Error("head", typeof status === "number" ? status : null, error);
  }
}

/** CopyObject (server side); `metadata` replaces the source's (REPLACE), absent = copied as is. */
export async function copyObject(
  client: S3Client,
  bucket: string,
  from: string,
  to: string,
  opts: { metadata?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<void> {
  try {
    await client.send(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: to,
        CopySource: `${bucket}/${from.split("/").map(encodeURIComponent).join("/")}`,
        ...(opts.metadata ? { MetadataDirective: "REPLACE", Metadata: opts.metadata, ContentType: BACKUP_CONTENT_TYPE } : { MetadataDirective: "COPY" }),
      }),
      opts.signal ? { abortSignal: opts.signal } : {},
    );
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
    throw new R2Error("copy", typeof status === "number" ? status : null, error);
  }
}

// ── one run ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface BackupRunInput {
  settings: ConfiguredBackup;
  jobId: string;
  attempt: number;
  /** The UTC day of the scheduled copy (the payload's `day`). */
  day: string;
  manual: boolean;
  now: () => number;
  signal: AbortSignal;
  log: Logger;
  timeoutMs?: number;
  prefixArgv?: string[];
  childEnv?: Record<string, string>;
  partBytes?: number;
}

export interface BackupRunResult {
  key: string;
  weeklyKey: string | null;
  plainBytes: number;
  cipherBytes: number;
  sha256: string;
  tocEntries: number;
  tables: number;
  schemaHead: string | null;
  pgDumpVersion: string;
  dbBytes: number | null;
  durationMs: number;
  backupsTotalBytes: number;
  deleted: number;
  /** Retention deletes the store refused (e.g. a copy still under the bucket lock): logged, never a failed backup. */
  retentionRefused: number;
  suspectShrink: boolean;
  previousPlainBytes: number | null;
  /** The day's object was already stored by an earlier attempt of this job: no new dump. */
  reused: boolean;
}

/** The object metadata keys (S3 user metadata, lower-case). */
export const META = {
  sha256: "sha256",
  plainBytes: "plain-bytes",
  cipherBytes: "cipher-bytes",
  tocEntries: "toc-entries",
  tables: "table-count",
  schemaHead: "schema-head",
  pgDumpVersion: "pg-dump-version",
  jobId: "job-id",
  createdAt: "created-at",
} as const;

const intMeta = (m: Record<string, string>, k: string): number | null => (/^\d{1,15}$/.test(m[k] ?? "") ? Number(m[k]) : null);

/** Dumps, checks, encrypts and stores one copy, then the weekly copy and the retention (§8.6). */
export async function runBackup(input: BackupRunInput): Promise<BackupRunResult> {
  const started = input.now();
  const { settings, log } = input;
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? BACKUP_TIMEOUT_MS)]);
  const client = r2Client(settings.r2);
  const bucket = settings.r2.bucket;
  const key = input.manual ? manualKey(settings.prefix, new Date(started)) : dailyKey(settings.prefix, input.day);

  let stored: Omit<BackupRunResult, "weeklyKey" | "durationMs" | "backupsTotalBytes" | "deleted" | "retentionRefused" | "suspectShrink" | "previousPlainBytes">;
  const existing = input.manual ? null : await headObject(client, bucket, key, signal);
  if (existing) {
    // An earlier attempt stored the day's copy and failed later (weekly copy, retention): never dump again, and
    // never try to overwrite it (the bucket lock would refuse).
    if (existing.metadata[META.jobId] !== input.jobId) log.warn("the day's copy exists from another job: reused", { key });
    stored = {
      key,
      plainBytes: intMeta(existing.metadata, META.plainBytes) ?? 0,
      cipherBytes: existing.size,
      sha256: existing.metadata[META.sha256] ?? "",
      tocEntries: intMeta(existing.metadata, META.tocEntries) ?? 0,
      tables: intMeta(existing.metadata, META.tables) ?? 0,
      schemaHead: existing.metadata[META.schemaHead] ?? null,
      pgDumpVersion: existing.metadata[META.pgDumpVersion] ?? "",
      dbBytes: null,
      reused: true,
    };
  } else {
    const catalogue = await readCatalogue(settings.databaseUrl);
    const version = await pgDumpVersion(settings.pgDumpCmd, { ...(input.childEnv ?? baseChildEnv()), ...pgEnvFromUrl(settings.databaseUrl) });
    const tmp = tmpKey(settings.prefix, input.jobId, input.attempt);
    const dumped = await dumpEncryptUpload({
      settings,
      client,
      key: tmp,
      tables: catalogue.tables,
      signal,
      log,
      ...(input.prefixArgv ? { prefixArgv: input.prefixArgv } : {}),
      ...(input.childEnv ? { childEnv: input.childEnv } : {}),
      ...(input.partBytes ? { partBytes: input.partBytes } : {}),
    });
    const metadata: Record<string, string> = {
      [META.sha256]: dumped.sha256,
      [META.plainBytes]: String(dumped.plainBytes),
      [META.cipherBytes]: String(dumped.cipherBytes),
      [META.tocEntries]: String(dumped.tocEntries),
      [META.tables]: String(catalogue.tables.length),
      [META.schemaHead]: catalogue.schemaHead ?? "none",
      [META.pgDumpVersion]: version.replace(/[^\x20-\x7e]/g, ""),
      [META.jobId]: input.jobId,
      [META.createdAt]: new Date(input.now()).toISOString(),
    };
    try {
      await copyObject(client, bucket, tmp, key, { metadata, signal });
    } catch (error) {
      await deleteObject(client, bucket, tmp).catch(() => undefined);
      throw new BackupStageError("copy", error instanceof Error ? error.message : "copy failed", { cause: error });
    }
    await deleteObject(client, bucket, tmp, signal).catch((error: unknown) => log.warn("tmp object not deleted (retention takes it)", { error }));
    stored = {
      key,
      plainBytes: dumped.plainBytes,
      cipherBytes: dumped.cipherBytes,
      sha256: dumped.sha256,
      tocEntries: dumped.tocEntries,
      tables: catalogue.tables.length,
      schemaHead: catalogue.schemaHead,
      pgDumpVersion: version,
      dbBytes: catalogue.dbBytes,
      reused: false,
    };
  }

  // ── listing: the weekly copy (when missing), the previous copy, the retention ──
  const objects: BackupObject[] = [];
  try {
    for await (const o of listObjects(client, bucket, `${settings.prefix}/`, { signal })) objects.push(o);
  } catch (error) {
    throw new BackupStageError("retention", error instanceof Error ? error.message : "list failed", { cause: error });
  }
  let weekly: string | null = null;
  if (!input.manual && isWeeklyDay(input.day)) {
    weekly = weeklyKey(settings.prefix, new Date(`${input.day}T12:00:00.000Z`));
    if (!objects.some((o) => o.key === weekly)) {
      try {
        await copyObject(client, bucket, key, weekly, { signal });
      } catch (error) {
        throw new BackupStageError("weekly", error instanceof Error ? error.message : "weekly copy failed", { cause: error });
      }
      objects.push({ key: weekly, size: stored.cipherBytes, lastModified: new Date(input.now()) });
    }
  }
  if (!objects.some((o) => o.key === key)) objects.push({ key, size: stored.cipherBytes, lastModified: new Date(input.now()) });

  const prev = previousCopy(settings.prefix, objects, [key]);
  let previousPlainBytes: number | null = null;
  if (prev) {
    const head = await headObject(client, bucket, prev.key, signal).catch(() => null);
    previousPlainBytes = (head && intMeta(head.metadata, META.plainBytes)) ?? prev.size;
  }
  const plan = selectRetention({
    prefix: settings.prefix,
    objects,
    now: new Date(input.now()),
    todayPlainBytes: stored.plainBytes,
    previousPlainBytes,
    keep: [key, ...(weekly ? [weekly] : [])],
  });
  if (plan.suspectShrink) log.error("backup shrank: retention skipped", { plainBytes: stored.plainBytes, previousPlainBytes });
  let deleted = 0;
  let totalBytes = plan.totalBytes;
  let retentionRefused = 0;
  if (plan.delete.length > 0) {
    // The day's copy is stored and verified: a refused delete is a warning (the next run, or the R2 lifecycle rule,
    // takes the object), never a failed backup.
    const r = await deleteEach(client, bucket, plan.delete, signal);
    deleted = r.deleted;
    retentionRefused = r.refused.length;
    for (const f of r.refused) {
      totalBytes += objects.find((o) => o.key === f.key)?.size ?? 0;
      log.warn("retention: delete refused, kept for a later run", { key: f.key, status: f.status });
    }
  }
  return {
    ...stored,
    weeklyKey: weekly,
    durationMs: input.now() - started,
    backupsTotalBytes: totalBytes,
    deleted,
    retentionRefused,
    suspectShrink: plan.suspectShrink,
    previousPlainBytes,
  };
}
