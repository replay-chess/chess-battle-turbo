// member-default: the parent of almost every scenario. One paying member with four weeks of games, and an answer for
// every endpoint the apps call.
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { IAP_RESULTS } from "@repo/contracts/http/billing.plain";
import { LEGAL_CONTENT_IDS } from "@repo/contracts/http/legal";
import { weaknessMatchTheme } from "@repo/chess-training/weakness/drill";
import * as A from "../account";
import { CARDS, cardsOfGame, type BankCard } from "../bank";
import * as Cat from "../catalog";
import * as Coach from "../coach";
import { gameByKey, HERO, LIBRARY, type LibGame } from "../library";
import * as Misc from "../misc";
import { bundled, ME, PEOPLE } from "../people";
import * as Play from "../play";
import * as R from "../review";
import * as T from "../tournaments";
import { LIVE, liveScripts, type Live } from "../socket";
import * as Train from "../training";
import { days, hours, isoAt, minutes, must, NOW_ISO, NOW_MS, refOf, utc, uuidOf } from "../util";
import { Scenario, type SseBody } from "../writer";

export const PAGE = 30;
type GamesQuery = Record<string, string>;

const POOLS = ["bullet", "blitz", "rapid"] as const;
const counts = (all: readonly LibGame[]) => ({ all: all.length, replay: all.filter((g) => g.source === "replay").length, chesscom: all.filter((g) => g.source === "chesscom").length, lichess: all.filter((g) => g.source === "lichess").length });

/** Every filter an app offers on the archive, one value at a time. */
const GAME_FILTERS: [GamesQuery, (g: LibGame, r: GameRowDTO) => boolean][] = [
  ...(["win", "loss", "draw"] as const).map((v): [GamesQuery, (g: LibGame) => boolean] => [{ result: v }, (g) => g.result === v]),
  ...(["bullet", "blitz", "rapid", "classical"] as const).map((v): [GamesQuery, (g: LibGame) => boolean] => [{ tc: v }, (g) => g.timeClass === v]),
  ...(["replay", "chesscom", "lichess"] as const).flatMap((v): [GamesQuery, (g: LibGame) => boolean][] => [
    [{ source: v }, (g) => g.source === v],
    [{ src: v }, (g) => g.source === v],
  ]),
  ...["1", "true"].flatMap((v): [GamesQuery, (g: LibGame, r: GameRowDTO) => boolean][] => [
    [{ moments: v }, (_, r) => r.momentsCount > 0],
    [{ legend: v }, (g) => g.legend !== null],
  ]),
  ...["tal", "italian"].map((q): [GamesQuery, (g: LibGame) => boolean] => [{ q }, (g) => g.opponent.name.toLowerCase().includes(q) || (g.opening?.name ?? "").toLowerCase().includes(q)]),
  ...["midwinter-opera-arena", "kasparov-night", "game-of-the-century-cup"].map((t): [GamesQuery, (g: LibGame) => boolean] => [{ tournament: t }, (g) => g.tournament === t]),
];

export function gamesRoutes(s: Scenario, all: readonly LibGame[], filters = GAME_FILTERS): void {
  const page = (query: GamesQuery | undefined, games: readonly LibGame[]) => {
    const meta = (from: number) => ({ nextCursor: from + PAGE < games.length ? `p${from / PAGE + 2}` : null });
    for (let from = 0; from === 0 || from < games.length; from += PAGE) {
      const rows = games.slice(from, from + PAGE).map(R.rowOf);
      const q = from === 0 ? query : { ...query, cursor: `p${from / PAGE + 1}` };
      s.ok("me.games", rows, { ...(q ? { query: q } : {}), meta: from === 0 ? { ...meta(0), filteredTotal: games.length, counts: counts(all) } : meta(from) });
    }
    if (!query) s.ok("me.games", [], { query: { limit: "0" }, meta: { nextCursor: null, filteredTotal: games.length, counts: counts(all) } });
  };
  page(undefined, all);
  page({ q: "*" }, []);
  for (const [query, test] of filters) page(query, all.filter((g) => test(g, R.rowOf(g))));
}

/** The socket scripts, the games they open and the reviews of the games they finish. */
export function liveRoutes(s: Scenario, scripts: readonly Live[]): void {
  for (const { script, games } of scripts) {
    s.socket(script);
    for (const g of games) {
      s.ok("games.detail", g.detail, { params: { ref: g.ref } });
      if (g.finished) reviewRoutes(s, [g.finished]);
    }
  }
}

/** The routes of every game of the library: record, review, status, PGN, coach. */
export function gameRoutes(s: Scenario, games: readonly LibGame[]): void {
  for (const g of games) s.ok("games.detail", Play.gameDetail(g), { params: { ref: g.ref } });
  reviewRoutes(s, games);
}

function reviewRoutes(s: Scenario, games: readonly LibGame[]): void {
  for (const g of games) {
    const params = { ref: g.ref };
    if (g.status === "none" || g.status === "skipped") {
      s.ok("review.get", R.reviewShell(g, g.status), { params });
      s.ok("review.status", R.pendingStatusOf(g, g.status), { params });
      continue;
    }
    if (g.status !== "done") {
      const total = g.pool.moves.length;
      const pending = g.status === "failed" ? "failed" : g.status === "queued" ? "queued" : "running";
      s.ok("review.get", R.pendingReviewOf(g, pending), { params });
      s.ok("review.status", R.pendingStatusOf(g, g.status, pending === "running" ? Math.round(total * 0.4) : 0), {
        params,
        ...(pending === "running" ? { then: [R.pendingStatusOf(g, "running", Math.round(total * 0.7)), R.pendingStatusOf(g, "running", total)] } : {}),
      });
      s.ok("coach.context", Coach.pendingContext(g, pending === "running" ? Math.round(total * 0.4) : 0), { query: { gameRef: g.ref } });
      continue;
    }
    s.ok("review.get", R.reviewOf(g), { params });
    s.ok("review.status", R.statusOf(g), { params });
    s.ok("review.completeView", R.completeViewOf(g), { params });
    s.ok("review.complete", completeOut(g), { params });
    s.raw("GET", `/api/review/${g.ref}/pgn`, pgnFile(g));
    s.raw("GET", `/api/games/${g.ref}/pgn`, pgnFile(g));
    if (g.legend) s.ok("review.legend", R.legendCompareOf(g), { params });
    s.ok("coach.context", Coach.gameContext(g), { query: { gameRef: g.ref } });
  }
}

const finished = (g: LibGame): R.Progress => {
  const p = R.progressOf(g);
  return p.completedAt ? p : { results: p.results.map((x) => x ?? "found"), startedAt: p.startedAt ?? isoAt(-minutes(6)), completedAt: NOW_ISO };
};
function completeOut(g: LibGame) {
  const p = finished(g);
  const v = R.completeViewOf(g, p);
  return { accuracy: v.accuracy, moments: v.moments.length, found: v.found, revealed: p.results.filter((r) => r === "revealed").length, isClean: v.isClean, bestThisMonth: v.bestThisMonth, completedAt: must(p.completedAt) };
}
const pgnFile = (g: LibGame) => ({ status: 200, headers: { "content-type": "application/x-chess-pgn; charset=utf-8", "content-disposition": `attachment; filename="replaychess-${g.playedAt.slice(0, 10)}-${g.opponent.name}.pgn"` }, body: Misc.pgnOf(g) });

/** The coach streams every scenario can use (README section 5). */
export const STREAMS: Record<string, () => SseBody> = {
  "coach-answer": () => Coach.answerStream("why_marked"),
  "coach-plan": () => Coach.answerStream("plan"),
  "coach-what-if": () => Coach.answerStream("what_if"),
  "coach-legend": () => Coach.answerStream("legend_style"),
  "coach-retraction": Coach.retractionStream,
  "coach-fallback": Coach.fallbackStream,
  "coach-error": Coach.errorStream,
  "coach-cut": Coach.cutStream,
  "coach-last-answer": Coach.lastAnswerStream,
};

export function catalogRoutes(s: Scenario): void {
  s.ok("catalog.legends", Cat.LEGEND_CARDS);
  for (const l of Cat.LEGEND_CARDS) {
    s.ok("catalog.legends.get", Cat.legendDetail(l.slug), { params: { slug: l.slug } });
    const mine = Cat.legendDetail(l.slug).positions.map((p) => p.position);
    s.ok("catalog.positions.list", mine, { query: { collection: `legend:${l.slug}` }, meta: positionsMeta(mine) });
  }
  const positionsMetaAll = positionsMeta(Cat.POSITIONS);
  s.ok("catalog.positions.list", Cat.POSITIONS, { query: { collection: "legend-practice" }, meta: positionsMetaAll });
  s.ok("catalog.positions.list", Cat.POSITIONS.slice(0, 3), { query: { collection: "featured" }, meta: positionsMeta(Cat.POSITIONS.slice(0, 3)) });
  for (const theme of positionsMetaAll.themes) {
    const rows = Cat.POSITIONS.filter((p) => p.themes.includes(theme.key));
    s.ok("catalog.positions.list", rows, { query: { collection: "legend-practice", theme: theme.key }, meta: positionsMetaAll });
  }
  for (const p of Cat.POSITIONS) s.ok("catalog.positions.get", Cat.positionDetail(p.slug), { params: { slug: p.slug } });
  const openings = Cat.OPENING_DETAILS.map(Cat.openingRow);
  s.ok("catalog.openings.list", openings, { meta: { nextCursor: null, total: openings.length } });
  for (const family of ["a", "b", "c", "d", "e"] as const) {
    const rows = Cat.OPENING_DETAILS.filter((o) => o.family === family);
    s.ok("catalog.openings.list", rows.map(Cat.openingRow), { query: { family }, meta: { nextCursor: null, total: rows.length } });
    s.ok("catalog.openings.index", { rows: rows.map((o) => [o.slug, o.eco, o.name, o.ref]) }, { query: { family } });
  }
  for (const q of ["italian", "sicilian", "queen", "gambit"]) {
    const rows = openings.filter((o) => o.name.toLowerCase().includes(q));
    s.ok("catalog.openings.list", rows, { query: { q }, meta: { nextCursor: null, total: rows.length } });
  }
  s.ok("catalog.openings.list", [], { query: { q: "*" }, meta: { nextCursor: null, total: 0 } });
  for (const o of Cat.OPENING_DETAILS) s.ok("catalog.openings.get", o, { params: { slug: o.slug } });
  s.ok("catalog.lessons.list", Cat.lessonsData());
}
export function positionsMeta(rows: readonly { themes: string[] }[]) {
  const keys = Array.from(new Set(rows.flatMap((p) => p.themes)));
  return { nextCursor: null, themes: keys.map((key) => ({ key, count: rows.filter((p) => p.themes.includes(key)).length })) };
}

/** What anybody can read without an account. */
export function publicRoutes(s: Scenario): void {
  s.ok("health.get", { ok: true, buildId: A.BUILD_ID, env: "test", time: NOW_ISO });
  s.ok("system.notice", { notice: null, clients: Misc.clients() });
  for (const platform of ["ios", "android", "web"] as const) s.ok("help.content", Misc.help(platform), { query: { platform } });
  s.ok("help.content", Misc.help("web"));
  for (const id of LEGAL_CONTENT_IDS) {
    s.ok("legal.content", Misc.legal(id, "ios"), { params: { id } });
    s.ok("legal.content", Misc.legal(id, "android"), { params: { id }, query: { platform: "android" } });
  }
  s.ok("consent.get", Misc.CONSENT);
  s.ok("consent.put", Misc.CONSENT, { echo: [{ op: "merge", from: "", into: "data.consent" }] });
  s.ok("contact.create", { reference: "RC-10428" });
  s.ok("feedback.create", null);
  s.ok("session.clear", null);
  for (const [q, results] of Object.entries(Misc.SEARCH_PUBLIC)) s.ok("search.public", { results }, { query: { q } });
  s.ok("search.public", { results: [] }, { query: { q: "*" } });
  s.ok("returnTarget.get", { kind: "legend_position", label: "The Opera Game", detail: "Paris 1858", verb: "play", fen: must(Cat.POSITIONS[0]).fen, orientation: "white" }, { query: { path: "/play/legends/opera-game" } });
  s.ok("returnTarget.get", { kind: "legend", label: "Paul Morphy", verb: "open" }, { query: { path: "/legends/paul-morphy" } });
  s.ok("returnTarget.get", { kind: "page", label: "Home", verb: "open" });
  for (const c of Play.CHALLENGES) s.ok("challenges.get", c, { params: { code: c.code } });
  s.error("challenges.get", "not_found", { message: "We cannot find this challenge." });
  s.ok("shared-positions.get", Play.sharedPosition(), { params: { code: Play.SHARED_CODE } });
  s.error("shared-positions.get", "gone", { message: "This position is no longer shared." });
  s.ok("share.get", sharedReview(HERO), { params: { code: R.shareCodeOf(HERO) } });
  s.error("share.get", "gone", { message: "This review is no longer shared." });
  for (const tab of ["live", "upcoming", "finished"] as const) s.ok("tournaments.list", T.list(tab), { query: { tab }, meta: { nextCursor: null } });
  for (const a of T.ARENAS) {
    const params = { slug: a.slug };
    s.ok("tournaments.get", T.snapshot(a), { params });
    s.ok("tournaments.participants", T.participants(a), { params, meta: { nextCursor: null } });
    s.ok("tournaments.standings", T.standings(a), { params });
    if (a.phase === "finished") s.ok("tournaments.results", T.results(a), { params });
    else s.error("tournaments.results", "conflict", { params, message: "This arena is not finished yet.", reason: "not_finished" });
    s.ok("tournaments.invite", T.inviteOf(a), { params: { code: a.code } });
  }
  for (const p of Object.values(PEOPLE)) {
    const params = { username: p.username };
    s.ok("players.get", A.publicProfile(p), { params });
    const rows = LIBRARY.filter((g) => g.source === "replay" && g.opponent.person?.ref === p.ref).map(A.theirRow);
    s.ok("players.games", rows, { params, meta: { nextCursor: null, total: rows.length } });
  }
  const own = { username: ME.username };
  const played = LIBRARY.filter((g) => g.source === "replay");
  s.ok("players.get", A.ownProfile(), { params: own });
  s.ok("players.games", played.slice(0, PAGE).map(R.rowOf), { params: own, meta: { nextCursor: null, total: played.length } });
  s.ok("players.milestones", A.milestones(), { params: own });
  s.ok("players.milestones", { achieved: A.milestones().achieved.slice(0, 2), next: [] });
  for (const pool of POOLS) {
    s.ok("players.ratingHistory", A.ratingHistory(pool), { query: { pool } });
    s.ok("players.stats", A.stats(pool), { params: own, query: { pool } });
    s.ok("players.stats", A.stats(pool, false, "They"), { query: { pool } });
  }
  s.ok("players.ratingHistory", A.ratingHistory("rapid"));
  s.ok("players.stats", A.stats("rapid"), { params: own });
  s.ok("players.stats", A.stats("rapid", false, "They"));
  for (const q of ["tal", "vera", "knight", "zug"]) s.ok("players.search", Misc.playersMatching(q), { query: { q } });
  s.ok("players.search", { items: [] });
}

function sharedReview(g: LibGame) {
  const review = R.reviewOf(g, { shared: true });
  const m = must(review.review?.moments[1] ?? review.review?.moments[0]);
  const p = (side: "w" | "b") => ({ name: review.players[side].name, rating: review.players[side].rating, isYou: review.players[side].isYou });
  const acc = must(review.analysis).accuracy;
  const { code, url, imageUrl, expiresAt } = R.shareInfoOf(g);
  return {
    code,
    url,
    imageUrl,
    expiresAt,
    review: {
      v: 1,
      kind: "review",
      players: { w: p("w"), b: p("b") },
      result: review.game.result,
      endLabel: review.game.endLabel,
      tcLabel: review.game.tc.label,
      playedOn: g.playedAt.slice(0, 10),
      startFen: review.game.startFen,
      moves: review.moves,
      san: review.san,
      j: must(review.analysis).j,
      evals: must(review.analysis).evals,
      accuracy: g.you === "w" ? { you: acc.w, opp: acc.b } : { you: acc.b, opp: acc.w },
      moment: { ply: m.ply, playedSan: m.playedSan, bestSan: m.bestSan, judgement: 9, caption: "Bg3 left the bishop on f5 without a defender. Rxf5 wins it.", arrow: [must(m.bestUci).slice(0, 2), must(m.bestUci).slice(2, 4)] },
      summary: ["A sharp Italian Game, level until move 19.", "White missed Rxf5, which wins a bishop.", "Two moves later Bxc6 gave a piece for a pawn."],
      gradingVersion: 1,
    },
  };
}
export const DESIGN_SHARE = () => sharedReview(HERO);

/** The Mistake Bank, whole and with every filter the page offers. */
export function bankRoutes(s: Scenario, cards: readonly BankCard[]): void {
  const page = Train.bankPage(cards);
  const meta = { nextCursor: null, complete: true };
  s.ok("train.bank", page, { meta });
  for (const f of page.facets.theme.slice(0, 6)) s.ok("train.bank", Train.bankPage(cards, { filter: (r) => r.theme.key === f.key }), { query: { theme: f.key }, meta });
  for (const f of page.facets.phase) s.ok("train.bank", Train.bankPage(cards, { filter: (r) => r.phase === f.key }), { query: { phase: f.key }, meta });
  for (const f of page.facets.source) s.ok("train.bank", Train.bankPage(cards, { filter: (r) => r.source === f.key }), { query: { source: f.key }, meta });
}

export function trainingRoutes(s: Scenario): void {
  s.ok("train.today", Train.today());
  bankRoutes(s, CARDS);
  s.ok("train.themes", { options: Train.themeOptions(), rating: Train.PUZZLE_RATING });
  s.ok("train.weakness.get", Train.WEAKNESS);
  s.ok("train.weakness.recompute", { status: "computing", queuedAt: NOW_ISO, scopeChanged: false });
  s.ok("train.weakness.seen", null);
  s.ok("train.prefs.get", Misc.TRAIN_PREFS);
  s.ok("train.prefs", Misc.TRAIN_PREFS, { echo: [{ op: "merge", from: "", into: "data" }] });

  sessionRoutes(s, CARDS, "rc:missedThreat");
}

/** Every session the runner can open, its answers and its end. Sessions can be read again by their ref. */
export function sessionRoutes(s: Scenario, cards: readonly BankCard[], pattern: string): void {
  // Today's bank session answers every kind but puzzles and the weakness drill.
  const queue = Train.dueQueue(cards);
  const daily = Train.session("daily", queue.slice(0, 10).map((c, i) => Train.bankItem(c, `a${i + 1}`)), { key: "daily" });
  const puzzles = puzzleSession();
  const drill = weaknessSession(cards, pattern);
  const single = Train.session("bank", [Train.bankItem(must(queue[0]), "a1")], { key: "single" });
  s.ok("train.sessions.create", daily);
  s.ok("train.sessions.create", puzzles, { body: { kind: "puzzles" } });
  s.ok("train.sessions.create", drill, { body: { kind: "weakness" } });
  for (const session of [daily, puzzles, drill, single]) s.ok("train.sessions.get", session, { params: { ref: session.ref } });
  s.ok("train.sessions.extend", { items: Train.freshPuzzles("fork", 5, 10).map((p, i) => Train.puzzleItem(p, `p${i + 21}`)), stream: true });
  const grades = ["good", "good", "hard", "again", "good", "easy", "good", "good", "good", "hard"] as const;
  s.ok("train.sessions.end", Train.summary("bank", daily.items, daily.items.map((_, i) => ({ grade: must(grades[i % grades.length]), hint: i === 7 }))));
  s.ok("train.sessions.end", Train.summary("puzzles", puzzles.items, puzzles.items.map((_, i) => ({ grade: i === 4 ? "again" : "good" })), { ratingDelta: 23 }), { params: { ref: puzzles.ref } });
  s.ok("train.attempts", {
    results: [
      { clientAttemptId: uuidOf("attempt"), status: "ok", card: { ref: must(queue[0]).key, due: utc("2026-12-28T08:00"), dueLabel: "in 4 days", mastery: 2, reps: 3, scheduled: true, requeued: false }, solveStreak: 1, dayStreak: Train.STREAK.current, theme: { key: must(CARDS[0]).mistake.primaryTheme, pct: 58 } },
    ],
    capRemaining: Train.capOf(cards).capRemaining - 1,
    planDone: 0,
    bankDue: Train.bankPage(cards).counts.due - 1,
  }, { echo: [{ op: "each", from: "attempts", into: "data.results", copy: ["clientAttemptId"] }] });
  s.ok("train.cards.skip", { suspendedUntil: utc("2026-12-31T08:00"), label: "in 7 days" });
  s.ok("train.cards.remove", null);
}
/** "Drill Missed threats": the member's own positions first, then matched puzzles. */
function weaknessSession(cards: readonly BankCard[], pattern: string) {
  const own = cards.filter((c) => c.mistake.themes.includes(pattern)).slice(0, 6).map((c, i) => Train.bankItem(c, `w${i + 1}`, false));
  const puzzles = Train.freshPuzzles(must(weaknessMatchTheme(pattern)), 10 - own.length);
  return Train.session("weakness", [...own, ...puzzles.map((p, i) => Train.puzzleItem(p, `w${own.length + i + 1}`))], { key: "weakness", theme: pattern });
}
export const puzzleSession = () => {
  const themes = ["fork", "pin", "mateIn2", "skewer", "discoveredAttack"];
  const items = themes.flatMap((t) => Train.freshPuzzles(t, 2)).map((p, i) => Train.puzzleItem(p, `p${i + 1}`));
  return Train.session("puzzles", items, { key: "puzzles", stream: true });
};

/** What the member sees about the membership. */
export function billingReads(s: Scenario, row: A.RowName): void {
  const view = A.membership(row);
  s.ok("billing.membership", view);
  s.ok("billing.details", A.billingDetails(row));
  s.ok("subscription.get", A.legacySubscription(row));
  s.ok("billing.refresh", { entitlement: A.entitlement(row), refreshed: true, scheduledChange: null, legacy: A.legacySubscription(row), membership: view });
  const ent = A.entitlement(row);
  const plan = view.plan.interval === null ? null : { interval: view.plan.interval, priceCents: view.plan.priceCents ?? A.PRICE.monthly, lifetime: false };
  s.ok("billing.activation", { state: ent.member ? "active" : "not_found", reason: null, resumeUrl: null, entitlement: A.entitlement(row), trial: { active: ent.trial.active, endsAt: ent.trial.endsAt, chargeDate: ent.trial.active ? ent.trial.endsAt : null }, plan, emailMasked: Misc.EMAIL_MASKED, reference: "sub_fix…88", waitedMs: 0 });
}

/** What the member can do about it. On the website: the apps only show the result. */
export function billingActions(s: Scenario): void {
  const answer = (name: A.RowName, message: string) => ({ membership: A.membership(name), message });
  const renews = must(A.membership("member").periodEnd);
  purchaseRoutes(s, "member", "member", "beside_web");
  s.ok("billing.checkout", { checkoutUrl: "https://checkout.example.com/session/fixture", sessionId: "chk_fixture", plan: "monthly", trial: false, chargeDate: NOW_ISO, priceCents: A.PRICE.monthly, currency: "USD", interval: "month" });
  s.ok("billing.portal", { url: "https://billing.example.com/portal/fixture" });
  s.raw("GET", "/api/billing/invoices/{paymentId}", { status: 200, headers: { "content-type": "application/pdf" }, body: "%PDF-1.4 fixture invoice" });
  s.ok("subscription.cancel", answer("cancelling", "Your membership ends on January 5. You keep access until then."));
  s.ok("subscription.resume", answer("member", "Welcome back. Your membership renews on January 5."));
  s.ok("subscription.pause", answer("paused", "Your membership is paused for one month."));
  s.ok("subscription.changePlan", { ...answer("switching", "You switch to the yearly plan on January 5."), change: "upgrade", paymentLink: null });
  s.ok("subscription.changePlan.cancel", { membership: A.membership("member") });
  s.ok("subscription.changePlan.preview", {
    change: "upgrade",
    estimate: { amountCents: A.PRICE.yearly, currency: "USD", effectiveAt: renews },
    preview: { immediateChargeCents: 0, currency: "USD", taxCents: 0, customerCreditsCents: 0, effectiveAt: renews, lineItems: [{ type: "subscription", name: "Coaching, yearly", description: null, quantity: 1, unitPriceCents: A.PRICE.yearly, prorationFactor: 1, taxCents: 0 }], newPlan: { productId: A.CATALOG.yearly, planKey: "yearly", interval: "year", priceCents: A.PRICE.yearly, nextBillingDate: renews, status: "active" } },
  });
  s.ok("subscription.paymentMethod", { paymentLink: "https://billing.example.com/card/fixture", expiresOn: isoAt(hours(24)) });
}

/** What the server answers after a purchase in a store. `result` says whether the purchase is the membership now. */
export function purchaseRoutes(s: Scenario, apple: A.RowName, google: A.RowName, result: (typeof IAP_RESULTS)[number] = "applied"): void {
  const bought = (store: "app_store" | "google_play", row: A.RowName) => ({ entitlement: A.entitlement(row), membership: A.membership(row), purchase: { store, plan: A.membership(row).plan.interval === "year" ? "yearly" : "monthly", status: "active", result } });
  s.ok("billing.iap.apple", bought("app_store", apple));
  s.ok("billing.iap.google", bought("google_play", google));
}

export function accountRoutes(s: Scenario, row: A.RowName): void {
  s.ok("me.get", A.me(row));
  s.ok("me.badges", A.badges());
  s.ok("home.get", A.home());
  s.ok("me.onboarding", { onboarding: A.DONE_ONBOARDING, timeZone: "Europe/London" });
  s.ok("me.preferences.get", Misc.PREFS);
  s.ok("me.preferences.update", { ...Misc.PREFS, version: Misc.PREFS.version + 1, updatedAt: NOW_ISO }, { echo: [{ op: "merge", from: "patch", into: "data.prefs" }] });
  s.ok("me.profile.get", A.myProfile());
  s.ok("me.profile.update", A.myProfile(), { echo: [{ op: "merge", from: "", into: "data" }] });
  s.ok("me.profile.overview", A.ownProfile());
  const key = `avatars/${ME.ref}/${uuidOf("avatar")}.webp`;
  s.ok("me.avatar.uploadUrl", { uploadUrl: "https://uploads.example.com/avatar", method: "PUT", headers: { "content-type": "image/webp" }, key, publicUrl: bundled("avatar-knightowl"), expiresAt: isoAt(minutes(10)) });
  s.raw("PUT", "/avatar", { status: 200, headers: { "content-type": "text/plain" }, body: "" });
  s.ok("usernames.availability", { available: false, reason: "taken", suggestion: "knightowl_881" }, { query: { u: "vera_b" } });
  s.ok("usernames.availability", { available: false, reason: "reserved" }, { query: { u: "admin" } });
  s.ok("usernames.availability", { available: true });
  s.ok("me.username.update", { username: "night_owl_88", usernameKey: "night_owl_88", nextChangeAt: isoAt(days(30)) }, { echo: [{ op: "merge", from: "", into: "data" }] });
  s.ok("me.games.reviewBatch", { queued: 1, alreadyDone: 0, skipped: [] });
  s.raw("GET", "/api/me/games/export.pgn", { status: 200, headers: { "content-type": "application/x-chess-pgn; charset=utf-8", "content-disposition": 'attachment; filename="replaychess-games.pgn"' }, body: LIBRARY.slice(0, 5).map(Misc.pgnOf).join("\n") });
  s.ok("me.export.create", Misc.exportState("queued"));
  s.ok("me.export.get", Misc.exportState("none"), { then: [Misc.exportState("running"), Misc.exportState("ready")] });
  s.raw("GET", "/api/me/export/download", { status: 200, headers: { "content-type": "application/zip" }, body: "fixture archive" });
  s.ok("me.deletionPreview", Misc.deletionPreview());
  s.error("me.delete", "reverification_required", { message: "Confirm that it is you." });
  s.ok("me.blocks.list", Misc.BLOCKS, { meta: { nextCursor: null } });
  s.ok("me.blocks.create", { username: "salty_sven", blockedAt: NOW_ISO }, { echo: [{ op: "merge", from: "", into: "data" }] });
  s.ok("me.blocks.delete", null);
  for (const pool of POOLS) {
    s.ok("me.stats", A.stats(pool), { query: { pool } });
    s.ok("me.ratingHistory", A.ratingHistory(pool), { query: { pool } });
  }
  s.ok("me.stats", A.stats("rapid"));
  s.ok("me.ratingHistory", A.ratingHistory("rapid"));
  s.ok("me.milestones", A.milestones());
  for (const p of [ME, ...Object.values(PEOPLE)]) s.ok("players.viewer", A.viewerOf(p), { params: { username: p.username } });
  for (const q of ["tal", "vera", "knight", "zug"]) s.ok("me.players.search", Misc.playersMatching(q), { query: { q } });
  s.ok("me.players.search", { items: [] });
  s.ok("me.push.list", Misc.PUSH_LIST);
  s.ok("me.push.create", { id: refOf("push:new"), nextReminderAt: utc("2026-12-24T19:00") });
  s.ok("me.push.delete", null);
  s.ok("me.push.test", { notificationId: refOf("push:test") });
  s.ok("push.clicked", null);
  s.ok("me.pushDevices.create", { id: refOf("push:phone"), nextReminderAt: utc("2026-12-24T19:00") });
  s.ok("me.pushDevices.delete", null);
  for (const q of ["tal", "opera", "morphy", "fischer", "sicilian", "cancel", "vera"]) s.ok("search.me", { results: Misc.searchMe(q) }, { query: { q } });
  s.ok("search.me", { results: [] }, { query: { q: "*" } });
  s.ok("reports.create", { ref: refOf("report"), duplicate: false });
  s.ok("socket-token.get", { token: "fixture-socket-token", expiresAt: Math.floor((NOW_MS + hours(1)) / 1000) });
}

export function linkedAccountRoutes(s: Scenario): void {
  s.ok("accounts.list", { items: [A.account("chesscom"), A.account("lichess")] });
  s.ok("accounts.chesscom.lookup", Misc.lookup("chesscom"));
  for (const provider of ["chesscom", "lichess"] as const) {
    const params = { provider };
    s.ok("accounts.preview", Misc.preview(provider), { params });
    s.ok("accounts.sync", { run: A.run(provider, "queued") }, { params });
    s.ok("accounts.update", A.account(provider), { params, echo: [{ op: "merge", from: "", into: "data" }] });
    s.ok("accounts.unlink", { removed: true, purge: null }, { params });
    s.ok("accounts.unlink", { removed: true, purge: { games: LIBRARY.filter((g) => g.source === provider).length } }, { params, query: { deleteGames: "1" } });
  }
  s.ok("accounts.chesscom.link", { account: A.account("chesscom", { run: A.run("chesscom", "queued"), lastSyncAt: null, lastSyncOkAt: null, importedCount: 0 }), run: A.run("chesscom", "queued"), onboarding: A.DONE_ONBOARDING });
  s.ok("accounts.lichess.exchange", { account: A.account("lichess", { run: A.run("lichess", "queued"), lastSyncAt: null, lastSyncOkAt: null, importedCount: 0 }), run: A.run("lichess", "queued"), onboarding: A.DONE_ONBOARDING });
  const first = { gameRef: gameByKey("design").ref, analysisStatus: "done", momentsCount: 3 };
  s.ok("import.status", { runs: [A.run("chesscom", "running")], firstReview: null }, { then: [{ runs: [A.run("chesscom", "running", { imported: 17, analysisQueued: 17, analysed: 11 })], firstReview: first }, { runs: [A.run("chesscom", "done"), A.run("lichess", "done")], firstReview: first }] });
  s.ok("import.retry", { run: A.run("chesscom", "queued", { trigger: "retry" }) });
}

export function reviewWrites(s: Scenario): void {
  s.ok("review.analyse", { status: "queued", position: 1, etaSec: 40 });
  s.ok("review.retry", { status: "queued", resumeFromPly: 0, etaSec: 45 });
  s.ok("review.progress", null);
  s.ok("review.legend.compute", { status: "computing" });
  for (const c of cardsOfGame(HERO)) s.ok("review.moment", { ply: c.ply, inBank: true, card: { ref: c.key, dueAt: c.due.toISOString(), dueLabel: "tomorrow" } }, { params: { ref: HERO.ref, ply: String(c.ply) } });
  s.ok("review.moment", { ply: 36, inBank: true, card: { ref: must(CARDS[0]).key, dueAt: utc("2026-12-25T08:00"), dueLabel: "tomorrow" } }, { echo: [{ op: "merge", from: "", into: "data" }] });
  s.ok("share.create", R.shareInfoOf(HERO));
  s.ok("share.update", R.shareInfoOf(HERO), { echo: [{ op: "merge", from: "", into: "data" }] });
  s.ok("share.revoke", null);
}

export function playRoutes(s: Scenario): void {
  s.ok("play.hub", Cat.hub());
  s.ok("play.legend.resume", { gameRef: gameByKey("opera-left").ref }, { params: { slug: "opera-game" } });
  s.ok("play.legend.resume", { gameRef: null });
  const legendGame = Play.newBotGame("new:legend", "opera-game", 1200, null, "w");
  const botGame = Play.newBotGame("new:bot", null, 1200, [300, 3], "w");
  s.ok("games.create", { game: botGame });
  s.ok("games.create", { game: legendGame }, { body: { mode: "LEGEND_BOT" } });
  for (const g of [legendGame, botGame]) s.ok("games.detail", { snapshot: g, ratings: null, pairCapped: false, positionSlug: g === legendGame ? "opera-game" : null }, { params: { ref: g.ref } });
  s.ok("games.checkpoint", null);
  s.ok("games.complete", Play.completed());
  const opera = must(LIBRARY.find((g) => g.legend?.slug === "opera-game" && g.status === "done"));
  const facts = must(R.comparisonOf(opera));
  s.ok("games.complete", Play.completed({ comparison: facts as never, legend: { foundLegendMove: true, legendMoveSan: "Nxb5", userFirstSan: "Nxb5", legendMateMove: 17, teaserKey: "found", next: { slug: "byrne-fischer-1956", title: "The Game of the Century" } } }), { params: { ref: legendGame.ref } });
  const [plain, withLegend] = [must(Play.CHALLENGES[0]), must(Play.CHALLENGES[1])];
  const created = (c: typeof plain) => ({ code: c.code, url: Play.challengeUrl(c.code), expiresAt: c.expiresAt, challenge: c });
  s.ok("challenges.create", created(plain));
  s.ok("challenges.create", created(withLegend), { body: { startFrom: "legend" } });
  s.ok("challenges.accept", { gameRef: LIVE.friend, you: "w", rated: false });
  s.ok("challenges.decline", null);
  s.ok("challenges.cancel", null);
  s.ok("shared-positions.create", { code: Play.SHARED_CODE, url: Play.sharedUrl(Play.SHARED_CODE) });
  s.ok("shared-positions.revoke", null);
  for (const ply of Coach.momentPlies(HERO)) s.ok("practice.context", Play.practiceOfGame(HERO, ply), { query: { game: HERO.ref, ply: String(ply) } });
  for (const p of Cat.POSITIONS) s.ok("practice.context", Play.practiceOfPosition(p.slug), { query: { position: refOf(`position:${p.slug}`) } });
  // Any other moment or position: the asked moment of the main game, the Opera Game.
  s.ok("practice.context", Play.practiceOfGame(HERO, must(Coach.momentPlies(HERO)[0])), { query: { game: "*" } });
  s.ok("practice.context", Play.practiceOfPosition("opera-game"), { query: { position: "*" } });
  s.ok("practice.context", { source: "fen", fen: "4k3/8/4K3/4P3/8/8/8/8 w - - 0 1", sideToMove: "w", humanColor: "w", title: "Practice", fromLabel: null, botElo: 1600, backHref: "/play", compareHref: null, planLine: null }, { query: { fen: "*" } });
}

export function tournamentRoutes(s: Scenario): void {
  s.ok("me.tournaments", T.mine());
  for (const a of T.ARENAS) {
    const params = { slug: a.slug };
    const mine = T.myState(a);
    s.ok("tournaments.me", mine, { params, ...(a.joined ? {} : { then: [mine, T.joinedState(a)] }) });
    if (a.phase !== "finished") s.ok("tournaments.join", { me: a.joined ? mine : T.joinedState(a), lobbyUrl: `/tournaments/${a.slug}` }, { params });
    else s.ok("tournaments.results.me", T.myResults(a), { params });
  }
  s.ok("tournaments.leave", null);
  s.ok("tournaments.start", { phase: "live", startedAt: NOW_ISO, endsAt: isoAt(minutes(45)), lateJoinUntil: isoAt(minutes(35)) });
  s.ok("tournaments.end", { endsAt: isoAt(minutes(2)) });
}

export function learnRoutes(s: Scenario): void {
  s.ok("learn.progress", Cat.learnProgress(), { query: { scope: "all" } });
  for (const l of Cat.learnProgress().legends) s.ok("learn.progress", Cat.learnProgress(undefined, l.legendSlug), { query: { legend: l.legendSlug } });
  s.ok("learn.progress", { legends: [] });
  for (const l of Cat.LESSONS) s.ok("learn.lessons.get", { lesson: l, progress: Cat.LESSON_PROGRESS[l.slug] ?? null }, { params: { slug: l.slug } });
  const next = must(Cat.LESSONS[2]);
  s.ok("learn.lessons.progress", { status: "completed", lastPly: null, stars: 3, bestStars: 3, attempts: 1, milestone: null, next: { slug: next.slug, title: next.title, legendShort: next.legend.short }, planDone: 1 });
  s.ok("learn.openings.drill", { card: { ref: "o_italian1", due: utc("2026-12-28T08:00"), dueLabel: "in 4 days", created: true, rescheduled: false } });
}

export function coachRoutes(s: Scenario): void {
  s.ok("coach.context", Coach.generalContext());
  s.ok("coach.context", Coach.generalContext(), { query: { scope: "general" } });
  for (const ply of Coach.momentPlies(HERO)) {
    s.ok("coach.context", Coach.gameContext(HERO, { ply }), { query: { gameRef: HERO.ref, ply: String(ply) } });
    s.ok("coach.context", Coach.gameContext(HERO, { ply, explain: true, messages: [] }), { query: { gameRef: HERO.ref, ply: String(ply), explain: "1" } });
  }
  s.ok("coach.threads.messages", { items: Coach.olderMessages(), nextCursor: null }, { params: { ref: Coach.GENERAL_THREAD } });
  s.ok("coach.threads.messages", { items: Coach.heroMessages(), nextCursor: null });
  s.ok("coach.suggestions", { suggestions: Coach.generalChips() });
  s.ok("coach.hint", { text: "One of Black’s pieces has no defender. Look along the f-file.", verified: true, highlight: ["f5"] });
  s.ok("coach.messages.feedback", null);
  s.ok("coach.messages.stop", null);
  s.ok("coach.messages.get", Coach.answerMessage("why_marked"));
  for (const [name, stream] of Object.entries(STREAMS)) s.sseFile(name, stream());
  s.sse("coach.messages.create", ["coach-answer", "coach-plan"]);
  s.sse("coach.messages.create", ["coach-what-if"], { body: { kind: "whatif" } });
  s.sse("coach.messages.create", ["coach-legend"], { body: { chipKey: "legend_style" } });
  // The unusual streams are asked for by their name.
  for (const name of ["retraction", "error", "cut", "fallback", "last-answer"]) s.sse("coach.messages.create", [`coach-${name}`], { body: { question: `test ${name}` } });
  s.sse("coach.messages.retry", ["coach-answer"]);
}

export function memberDefault(): Scenario {
  const s = new Scenario("member-default", "A member with four weeks of games, reviews, training and an arena tonight", null);
  publicRoutes(s);
  catalogRoutes(s);
  accountRoutes(s, "member");
  linkedAccountRoutes(s);
  billingReads(s, "member");
  billingActions(s);
  gamesRoutes(s, LIBRARY);
  gameRoutes(s, LIBRARY);
  reviewWrites(s);
  playRoutes(s);
  tournamentRoutes(s);
  trainingRoutes(s);
  learnRoutes(s);
  coachRoutes(s);
  liveRoutes(s, liveScripts());
  return s;
}
