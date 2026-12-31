/**
 * Row counts of a pg_dump archive, per table, for the restore drill's integrity check (verify-1 correctness F1):
 *
 *   pg_restore --data-only --file=- < x.dump | pnpm exec tsx scripts/ops/dump-row-counts.ts > dump-counts.json
 *
 * Reads the plain SQL that `pg_restore --data-only` writes to stdout and counts the data lines of every
 * `COPY <schema>.<table> (…) FROM stdin;` block up to its `\.` terminator. COPY's text format escapes newlines inside
 * values (`\n`), so one line is one row. pg_dump writes a COPY block for every table, empty ones included (0 rows).
 * Output: JSON `{ "<table>": rows }` for the `public` schema (other schemas are left out), nothing else: no row value
 * is ever printed. verify-counts.ts --mode drill --dump-counts <file> then requires every restored table to hold
 * exactly that many rows.
 */
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COPY_START = /^COPY ("?)([A-Za-z_][\w$]*)\1\.("?)((?:[^"]|"")+?)\3 (?:\([^)]*\) )?FROM stdin;$/;

/** A streaming counter: feed it every line, then `finish()`. Keeps only the current table name and the counts. */
export function copyRowCounter(): { push(line: string): void; finish(): Record<string, number> } {
  const counts: Record<string, number> = {};
  // null: outside a block; "": inside a block of another schema (not counted); else the public table's name.
  let current: string | null = null;
  return {
    push(line: string) {
      if (current === null) {
        const m = COPY_START.exec(line);
        if (m) {
          current = m[2] === "public" ? m[4]!.replace(/""/g, '"') : "";
          if (current) counts[current] = counts[current] ?? 0;
        }
        return;
      }
      if (line === "\\.") current = null;
      else if (current) counts[current]! += 1;
    },
    finish() {
      if (current !== null) throw new Error("the archive's data ends inside a COPY block (truncated?)");
      return counts;
    },
  };
}

/** Counts the rows of every public-schema COPY block of the given lines. Throws on an unterminated block. */
export function countCopyRows(lines: Iterable<string>): Record<string, number> {
  const c = copyRowCounter();
  for (const line of lines) c.push(line);
  return c.finish();
}

async function main(): Promise<number> {
  const c = copyRowCounter();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) c.push(line);
  const counts = c.finish();
  if (Object.keys(counts).length === 0) {
    console.error("dump-row-counts: no COPY block in the input (not pg_restore --data-only output?)");
    return 1;
  }
  process.stdout.write(`${JSON.stringify(counts)}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`dump-row-counts failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
