// Captures a journal fixture set for test/journal-compat.int.test.ts (phase-13 plan §12.1, P23; P2 §7.6).
//
// The socket server of THIS checkout plays real games on a local Postgres (TEST_DATABASE_URL, loopback only), crashes
// mid-flight (the journal fsynced, nothing else written, as in test/restart.int.test.ts) and copies each game's
// `<ref>.ndjson` into test/fixtures/journals/<tag>/<scenario>.ndjson with a manifest.json that says how to replay it.
// Run it on the PREVIOUS production image's checkout (a git worktree of that tag) to make the set the next release's
// gate requires:
//
//   TEST_DATABASE_URL=… TEST_REALTIME_DATABASE_URL=… pnpm --filter web-socket exec tsx \
//     test/fixtures/journals/capture.ts --tag <image tag = commit SHA> --out <this repo>/apps/web-socket/test/fixtures/journals
//
// The refs inside a captured file are relocated by the test onto fresh rows (the `open` line's ref and colours), so a
// fixture set never depends on the database it was captured on. No personal data: the users are generated test rows.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { JOURNAL_VERSION, foldJournal } from "@repo/game-core";
import { parseJournal } from "../../../src/persist/journal";
import { closeAllClients, cmd, delay, testTiming } from "../../helpers";
import { assertLocal, disconnectAdmin, newJournalDir, playLine, startDbGame, startDbServer, TEST_URL, type DbServer, type GameOptions } from "../../db";

export interface JournalScenario {
  /** File name (without .ndjson) and the manifest key. */
  name: string;
  what: string;
  game: GameOptions;
  /** Plays the game on two connected seats; resolves when the moment to crash is reached. */
  play(seats: { W: import("socket.io-client").Socket; B: import("socket.io-client").Socket; ref: string }): Promise<void>;
  /** How the process ends: a crash (nothing but the journal written) or the SIGTERM drain (clocks frozen, flushed). */
  end: "crash" | "drain";
  /** What a reader that understands the file must do with it at boot. */
  expect: { restore: "journal" | "finished"; endMethod?: string };
}

export const SCENARIOS: JournalScenario[] = [
  {
    name: "midgame-no-checkpoint",
    what: "8 plies of a 5+0 game, none checkpointed (the journal is longer than the row)",
    game: { initialTimeSeconds: 300, incrementSeconds: 0 },
    play: async ({ W, B, ref }) => {
      await playLine(W, B, ref, ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"]);
    },
    end: "crash",
    expect: { restore: "journal" },
  },
  {
    name: "draw-declined-increment",
    what: "a 3+2 game: 6 plies, a draw offer declined (cooldown lines), 2 more plies",
    game: { initialTimeSeconds: 180, incrementSeconds: 2 },
    play: async ({ W, B, ref }) => {
      await playLine(W, B, ref, ["d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6"]);
      const offer = await cmd(W, "draw:offer", { ref });
      if (!offer.ok) throw new Error(`draw:offer ${JSON.stringify(offer)}`);
      await delay(60);
      const decline = await cmd(B, "draw:decline", { ref });
      if (!decline.ok) throw new Error(`draw:decline ${JSON.stringify(decline)}`);
      await delay(60);
      await playLine(W, B, ref, ["c1g5", "f8e7"], 6);
    },
    end: "crash",
    expect: { restore: "journal" },
  },
  {
    name: "mate-before-the-finish-write",
    what: "fool's mate: the journal holds the end line; the reader must finish the game at boot",
    game: { initialTimeSeconds: 300, incrementSeconds: 0 },
    play: async ({ W, B, ref }) => {
      await playLine(W, B, ref, ["f2f3", "e7e5", "g2g4", "d8h4"]);
    },
    end: "crash",
    expect: { restore: "finished", endMethod: "CHECKMATE" },
  },
  {
    name: "drained-for-deploy",
    what: "the deploy path: 10 plies of a 10+5 game, then the SIGTERM drain (clocks frozen: a freeze line, the row flushed)",
    game: { initialTimeSeconds: 600, incrementSeconds: 5 },
    play: async ({ W, B, ref }) => {
      await playLine(W, B, ref, ["c2c4", "e7e5", "b1c3", "g8f6", "g2g3", "d7d5", "c4d5", "f6d5", "f1g2", "d5b6"]);
    },
    end: "drain",
    expect: { restore: "journal" },
  },
];

/** A crash: the journal is on disk (fsynced), nothing else is written, sockets just drop. */
async function crash(s: DbServer): Promise<void> {
  await s.booted.journal?.sync();
  s.booted.persistence.stop();
  s.booted.handle.registry.destroyAll();
  await new Promise<void>((resolve) => s.booted.handle.io.close(() => resolve()));
  await s.sql.db.$disconnect();
}

export async function capture(tag: string, outRoot: string): Promise<void> {
  if (!TEST_URL) throw new Error("TEST_DATABASE_URL is required (a local Postgres)");
  assertLocal(TEST_URL);
  if (!/^[A-Za-z0-9._-]{4,64}$/.test(tag)) throw new Error("--tag: 4-64 characters of [A-Za-z0-9._-]");
  const outDir = join(outRoot, tag);
  mkdirSync(outDir, { recursive: true });
  const manifest: Record<string, unknown>[] = [];
  for (const sc of SCENARIOS) {
    const dir = newJournalDir();
    // Checkpoints far apart: the crash leaves the row behind the journal, as between two real checkpoints.
    const server = await startDbServer({ journalDir: dir, timing: testTiming({}, { checkpointPlies: 50, checkpointMaxAgeMs: 60_000 }) });
    const { game, W, B } = await startDbGame(server, sc.game);
    await sc.play({ W, B, ref: game.ref });
    await delay(100);
    if (sc.end === "crash") await crash(server);
    else {
      await server.booted.stop(); // the SIGTERM path: freeze, fsync, flush
      await server.sql.db.$disconnect();
    }
    closeAllClients();
    const file = join(dir, `${game.ref}.ndjson`);
    copyFileSync(file, join(outDir, `${sc.name}.ndjson`));
    const lines = parseJournal((await import("node:fs")).readFileSync(file, "utf8"));
    const fold = foldJournal(lines);
    manifest.push({
      file: `${sc.name}.ndjson`,
      what: sc.what,
      startingFen: sc.game.startingFen ?? null,
      initialTimeSeconds: sc.game.initialTimeSeconds ?? 300,
      incrementSeconds: sc.game.incrementSeconds ?? 0,
      lineTypes: [...new Set(lines.map((l) => l.t))].sort(),
      moves: fold.moves,
      end: sc.end,
      expect: sc.expect,
    });
  }
  let sha = "unknown";
  try {
    sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    // not a git checkout: the tag names the image
  }
  writeFileSync(
    join(outDir, "manifest.json"),
    `${JSON.stringify({ tag, journalVersion: JOURNAL_VERSION, capturedFromCommit: sha, capturedAt: new Date().toISOString(), generatedLocally: true, games: manifest }, null, 2)}\n`,
  );
  await disconnectAdmin();
}

const args = process.argv.slice(2);
if (args.includes("--tag")) {
  const tag = args[args.indexOf("--tag") + 1]!;
  const out = args.includes("--out") ? args[args.indexOf("--out") + 1]! : join(import.meta.dirname);
  capture(tag, out).then(
    () => process.exit(0),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    },
  );
}
