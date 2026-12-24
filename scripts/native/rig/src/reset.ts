// `rig reset`: one E2E user back to its registered state, with the repo's own writers
// (apps/web/e2e/scripts/provision-test-users.ts for A–R, apps/web/scripts/dev/personas.ts for S).
// Games, cards and ratings of a shared letter stay: the repo's tools refuse to delete them, and so does the rig.
import path from "node:path";
import { call, data, errorCode } from "./api";
import { Session } from "./clerk";
import { DEPS_ROOT, DEV_DB_HOST, env, log, print, RigError, webRequire } from "./env";
import { takeLock } from "./locks";
import { Player } from "./player";
import { emailOf, MEMBERS } from "./users";

const DEFAULT_PREFS = {
  board: { theme: "graphite", coords: "inside", lastMove: true, legalMoves: true, orientation: "auto", input: "both", premove: "one", autoQueen: false, tapConfirm: false },
  pieces: { set: "replaychess", shadow: "classic", size: "standard", animation: "normal", materialDiff: true },
  sound: { volume: 60, board: true, lowTimeTick: true, coachVoice: true, voiceRate: "1" },
  appearance: { theme: "system", dimBoardInDark: true, motion: "system", language: "en", singleKeyShortcuts: true },
  notifications: {
    channels: {
      challenge: { push: true, email: false },
      tournament_start: { push: true, email: true },
      tournament_new: { push: false, email: false },
      review_ready: { push: true, email: false },
      mistakes_due: { push: true, email: false },
      weekly_progress: { push: false, email: true },
      product_news: { push: false, email: false },
    },
    reminderTime: "19:00",
    quietHours: { enabled: true },
  },
  play: { lastTab: null, tc: null, botStrength: null, friendStart: null, friendRated: null, onlinePosition: null, colorBot: null, colorOnline: null },
};

/** The dev branch or nothing. Puts the values the repo's scripts read into this process. */
function devDatabase(): string {
  const e = env();
  for (const name of ["DIRECT_URL", "DATABASE_URL"] as const) {
    let host = "";
    try {
      host = new URL(e[name] ?? "").hostname;
    } catch {
      throw new RigError(`refusing: ${name} is missing or does not parse`);
    }
    if (!DEV_DB_HOST.test(host)) throw new RigError(`refusing: ${name} points at ${host}, which is not the known Neon dev branch host`);
  }
  for (const name of ["DIRECT_URL", "DATABASE_URL", "CLERK_SECRET_KEY", "HASH_PEPPER", "INTERNAL_API_SECRET", "ANALYSIS_WORKER_URL"]) {
    if (e[name]) process.env[name] = e[name];
  }
  for (const [name, value] of Object.entries(e)) if (/^E2E_(USER|POOL)_\w+_EMAIL$/.test(name)) process.env[name] = value;
  return e.DIRECT_URL!;
}

type Db = { $queryRawUnsafe<T>(sql: string, ...values: unknown[]): Promise<T>; $disconnect(): Promise<void> };

export async function reset(letter: string, opts: { persona?: string; force: boolean }): Promise<void> {
  if (opts.persona && letter !== "S") throw new RigError(`refusing: personas replace all data, and ${letter} is a shared user. Use: rig reset S --persona ${opts.persona}`, 2);
  if (letter === "S" && !opts.persona) throw new RigError("S is reset to a persona: --persona <name>. Names: cd apps/web && npx tsx scripts/dev/personas.ts --list", 2);
  const url = devDatabase();
  const email = emailOf(letter);
  takeLock(letter, "rig reset");
  const { PrismaClient } = webRequire("@repo/db") as { PrismaClient: new (o: { datasourceUrl: string }) => Db };
  const oneConnection = new URL(url);
  oneConnection.searchParams.set("connection_limit", "1");
  const db = new PrismaClient({ datasourceUrl: oneConnection.toString() });
  try {
    // The web e2e suite's own run lock (e2e/global-setup.ts): never write under a running suite.
    const [run] = await db.$queryRawUnsafe<Array<{ locked: boolean }>>("SELECT pg_try_advisory_lock(hashtext('rc-e2e-dev')) AS locked");
    if (!run?.locked && !opts.force) throw new RigError("a web e2e run or another reset holds the dev database (lock rc-e2e-dev). Wait, or pass --force if you are sure.", 75);

    if (letter === "S") {
      const { getPersona, resetPersona } = await import(path.join(DEPS_ROOT, "apps/web/scripts/dev/personas.ts"));
      try {
        getPersona(opts.persona);
      } catch (err) {
        throw new RigError((err as Error).message, 2);
      }
      await resetPersona("S", opts.persona, { databaseUrl: url, log: (line: string) => /cleared/.test(line) || log(line.replaceAll(email, "S")) });
      print(`reset   S is now "${opts.persona}"`);
      return;
    }

    const provision = await import(path.join(DEPS_ROOT, "apps/web/e2e/scripts/provision-test-users.ts"));
    provision.assertProvisionTarget(process.env);
    if (MEMBERS.includes(letter)) {
      await provision.entitleUser(db, letter, email, null);
      await provision.syncFixtureClaims(db, [email]);
      print(`reset   ${letter}: active member for a year, onboarded`);
      await tidy(letter, email, db);
    } else {
      const say = console.log;
      console.log = () => undefined;
      try {
        await provision.restoreReadOnlyUsers(db);
        await provision.clearReadOnlyTrialLedger(db);
      } finally {
        console.log = say;
      }
      print("reset   Q: trial used, no subscription. R: never a trial, no subscription. Both onboarded");
    }
    const s = await Session.open(letter);
    const me = await data(s, "GET", "/api/me");
    print(`check   ${letter}: ${me.entitlement.state}, trial ${me.entitlement.trial.eligible ? "available" : me.entitlement.trial.used ? "used" : "n/a"}, ${me.user.onboarded ? "onboarded" : "NOT onboarded"}`);
  } finally {
    await db.$disconnect();
  }
}

/** Through the API as the user itself: running games, open links, arenas not started, preferences. */
async function tidy(letter: string, email: string, db: Db): Promise<void> {
  const p = await Player.open(letter, { onDraw: "ignore", onRematch: "ignore" });
  try {
    const games = await db.$queryRawUnsafe<Array<{ ref: string; mode: string; side: "w" | "b" }>>(
      `SELECT g."referenceId" AS ref, g.mode::text AS mode, CASE WHEN g."whitePlayerId" = u.id THEN 'w' ELSE 'b' END AS side
         FROM games g JOIN users u ON u.id IN (g."whitePlayerId", g."blackPlayerId")
        WHERE lower(u.email) = lower($1) AND g.status = 'IN_PROGRESS' ORDER BY g.id DESC LIMIT 40`,
      email,
    );
    for (const g of games) {
      if (g.mode === "ONLINE" || g.mode === "FRIEND" || g.mode === "TOURNAMENT") {
        let ack = await p.socket.emit("game:join", { ref: g.ref }, 15_000);
        if (ack.ok) ack = await p.socket.emit("game:abort", { ref: g.ref });
        if (!ack.ok) ack = await p.socket.emit("game:resign", { ref: g.ref });
        print(`game    ${g.ref} (${g.mode.toLowerCase()}): ${ack.ok ? "ended" : `could not end it (${ack.code}); the server's sweep ends it within 30 min`}`);
        continue;
      }
      const { snapshot } = await p.api("GET", `/api/games/${g.ref}`);
      const moves: string[] = snapshot.moves ? snapshot.moves.split(" ") : [];
      const short = moves.length < 2;
      const r = await call(p.session, "POST", `/api/games/${g.ref}/complete`, {
        rev: snapshot.rev + 1,
        moves,
        clocksMs: snapshot.clocksMs,
        result: short ? "aborted" : g.side === "w" ? "b" : "w",
        method: short ? "aborted" : "resignation",
        assists: { hints: 0, undos: 0 },
        endedAtClient: Date.now(),
      });
      print(`game    ${g.ref} (bot): ${r.status === 200 ? "ended" : `${r.status} ${errorCode(r)}`}`);
    }
    const links = await db.$queryRawUnsafe<Array<{ code: string }>>(
      `SELECT c.code FROM challenges c JOIN users u ON u.id = c."creatorId"
        WHERE lower(u.email) = lower($1) AND c.status = 'OPEN' AND c."expiresAt" > (now() AT TIME ZONE 'UTC') LIMIT 20`,
      email,
    );
    for (const { code } of links) await call(p.session, "DELETE", `/api/challenges/${code}`);
    const mine = await p.api<{ items: Array<{ slug: string }> }>("GET", "/api/me/tournaments?status=lobby");
    for (const { slug } of mine.items) await call(p.session, "DELETE", `/api/tournaments/${slug}/participants/me`);
    const prefs = await call(p.session, "PATCH", "/api/me/preferences", { patch: DEFAULT_PREFS, baseVersion: 0 });
    if (prefs.status !== 200) throw new RigError(`preferences answered ${prefs.status} ${errorCode(prefs)}`);
    print(`tidy    ${games.length} running games, ${links.length} open links, ${mine.items.length} arenas not started; preferences back to the defaults`);
  } finally {
    await p.close();
  }
}
