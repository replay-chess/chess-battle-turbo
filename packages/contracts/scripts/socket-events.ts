// Builds docs/api/socket-events.md from the socket registry (phase-09 plan §7.3, §13.2 WP-A; interface check §7):
// every client → server command (payload fields, errors, own rate window) and every server → client event (who
// receives it, whether it carries `seq`, its byte budget, who may emit it over `/internal/emit`).
//   cd packages/contracts && npx tsx scripts/socket-events.ts > ../../docs/api/socket-events.md
// Deterministic (no time, no machine data); src/socket/test/socket-events-doc.test.ts fails when the committed file
// differs from a fresh render. Only the document goes to stdout.
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { INTERNAL_KIDS, kidMayEmit } from "../src/internal/auth";
import { COMMAND_NAMES, COMMANDS } from "../src/socket/commands";
import { DEFAULT_EVENT_BUDGET, QUEUE_JOIN_ACK_BUDGET } from "../src/socket/limits";
import { EMIT_EVENTS, type EmitEventSpec, type EventSpec, GAME_EVENT_SPECS, PRESENCE_EVENT_SPECS, QUEUE_EVENT_SPECS, SYSTEM_EVENT_SPECS } from "../src/socket/registry";
import { TOURNAMENT_EVENT_SPECS } from "../src/socket/registry";
import { TOURNAMENT_GAME_RESULT_BUDGET, TOURNAMENT_WATCH_ACK_BUDGET } from "../src/socket/tournament";

/** Top-level fields of an object schema: `name` or `name?` (optional), in declaration order. */
function fieldsOf(schema: z.ZodType): string {
  let s: z.ZodType = schema;
  // Unwrap refinements/pipes down to the object (zod 4 keeps checks on the object itself).
  if (!(s instanceof z.ZodObject)) {
    if (s instanceof z.ZodUnion) {
      return (s.options as z.ZodType[]).map(fieldsOf).join(" \\| ");
    }
    return "—";
  }
  const shape = s.shape as Record<string, z.ZodType>;
  const keys = Object.keys(shape);
  if (!keys.length) return "`{}`";
  return keys.map((k) => `\`${k}${shape[k]!.safeParse(undefined).success ? "?" : ""}\``).join(", ");
}

function emitters(event: string): string {
  const kids = INTERNAL_KIDS.filter((kid) => kidMayEmit(kid, event));
  return kids.length ? kids.map((k) => `\`${k}\``).join(", ") : "—";
}

function routeOf(spec: EventSpec): string {
  return spec.to.map((r) => `\`${r}\``).join(", ");
}

export function renderSocketEvents(): string {
  const lines: string[] = [];
  lines.push("# Socket protocol v2: commands and events");
  lines.push("");
  lines.push(
    "Generated from `@repo/contracts` (`packages/contracts/src/socket/{commands,registry}.ts`) by " +
      "`packages/contracts/scripts/socket-events.ts`. Do not edit by hand: run " +
      "`cd packages/contracts && npx tsx scripts/socket-events.ts > ../../docs/api/socket-events.md`.",
  );
  lines.push("");
  lines.push(
    "Every command is acked (`{ ok: true, … }` or `AckError`); every command may also answer `internal` and " +
      "`rate_limited`. Rooms are built only by `ROOM` (`socket/rooms.ts`). `sender` = only the socket that caused the " +
      "event; `all-games` = every game and spectate room. Events without a listed emitter are sent by the socket " +
      `server itself and can never be injected over \`/internal/emit\`. Budgets are serialised bytes (default ${DEFAULT_EVENT_BUDGET} B).`,
  );
  lines.push("");
  lines.push("## Commands (client → server)");
  lines.push("");
  lines.push("| Command | Payload | Ack errors | Own window |");
  lines.push("|---|---|---|---|");
  for (const name of COMMAND_NAMES) {
    const c = COMMANDS[name];
    const errors = c.errors.length ? c.errors.map((e) => `\`${e}\``).join(", ") : "—";
    const rate = c.rate ? `${c.rate.limit} / ${c.rate.windowMs / 1000} s` : "shared bucket only";
    lines.push(`| \`${name}\` | ${fieldsOf(c.payload)} | ${errors} | ${rate} |`);
  }
  lines.push("");
  lines.push(`The \`queue:join\` ack is a named size exception: ≤ ${QUEUE_JOIN_ACK_BUDGET} B (\`QUEUE_JOIN_ACK_BUDGET\`).`);
  lines.push("");
  lines.push(
    `P12 named exceptions: the \`tournament:watch\` ack ≤ ${TOURNAMENT_WATCH_ACK_BUDGET} B (\`TOURNAMENT_WATCH_ACK_BUDGET\`); \`game:result\` of a scored tournament game ≤ ${TOURNAMENT_GAME_RESULT_BUDGET} B (\`TOURNAMENT_GAME_RESULT_BUDGET\`).`,
  );
  lines.push("");

  const table = (title: string, specs: Record<string, EventSpec | EmitEventSpec>, withEmitters: boolean) => {
    lines.push(`## ${title}`);
    lines.push("");
    lines.push(withEmitters ? "| Event | To | seq | Budget | Emitted by | Fields |" : "| Event | To | seq | Budget | Fields |");
    lines.push(withEmitters ? "|---|---|---|---|---|---|" : "|---|---|---|---|---|");
    for (const [name, spec] of Object.entries(specs)) {
      const dev = "devOnly" in spec && spec.devOnly ? " (not in production)" : "";
      const cells = [`\`${name}\`${dev}`, routeOf(spec), spec.seq ? "yes" : "no", `${spec.budget} B`];
      if (withEmitters) cells.push(emitters(name));
      cells.push(fieldsOf(spec.schema));
      lines.push(`| ${cells.join(" | ")} |`);
    }
    lines.push("");
  };
  table("Game events (socket server)", GAME_EVENT_SPECS, false);
  table("Queue events (socket server, P9)", QUEUE_EVENT_SPECS, false);
  table("User-room events (`POST /internal/emit`)", EMIT_EVENTS, true);
  table("System events (socket server, signed ops broadcast, P11)", SYSTEM_EVENT_SPECS, false);
  table("Presence events (socket server, to ticket-holding watchers, P10)", PRESENCE_EVENT_SPECS, false);
  table("Tournament events (socket server, P12)", TOURNAMENT_EVENT_SPECS, false);
  return `${lines.join("\n")}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.stdout.write(`${renderSocketEvents()}\n`);
}
