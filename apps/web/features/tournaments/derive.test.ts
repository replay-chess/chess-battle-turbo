// Client derivations (phase-12 plan §4.1 aside CTAs, §5.2 merge and phase boundaries, §5.3 join state, §8.4, §8.6).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  asideCta,
  asideSecondary,
  currentPosition,
  defaultTab,
  displayJoinState,
  displayPhase,
  inviteTarget,
  joinViewState,
  lobbyViewState,
  mergeMine,
  nextBoundary,
  parseTab,
  withAutojoin,
} from "./derive";
import { DEMO_CARDS, DEMO_MINE, DEMO_NOW, demoList, FISCHER_POSITIONS, snapshotFixture } from "./fixtures";

const MIN = 60_000;

describe("phase on the ticker", () => {
  it("re-derives the server's phase from the card's times", () => {
    const f = DEMO_CARDS.fischer; // lobby, starts in 18:42
    assert.equal(displayPhase(f, DEMO_NOW), "lobby");
    const tal = DEMO_CARDS.tal;
    assert.equal(displayPhase(tal, Date.parse(tal.lobbyOpensAt) - 1), "upcoming");
    assert.equal(displayPhase(tal, Date.parse(tal.lobbyOpensAt)), "lobby", "the pill flips at lobbyOpensAt without a fetch");
    const op = DEMO_CARDS.opera;
    assert.equal(displayPhase(op, Date.parse(op.endsAt!) - 1), "live");
    assert.equal(displayPhase(op, Date.parse(op.endsAt!)), "finishing");
    assert.equal(displayPhase(DEMO_CARDS.kasparov, DEMO_NOW), "finished");
  });

  it("schedules the next boundary of the visible rows", () => {
    assert.equal(nextBoundary(demoList("live"), DEMO_NOW), Date.parse(DEMO_CARDS.opera.endsAt!));
    assert.equal(nextBoundary(demoList("upcoming"), DEMO_NOW), Date.parse(DEMO_CARDS.tal.lobbyOpensAt));
    assert.equal(nextBoundary(demoList("finished"), DEMO_NOW), null);
  });

  it("join state at the starting-soon edge and after late entry", () => {
    const f = DEMO_CARDS.fischer;
    assert.equal(displayJoinState(f, Date.parse(f.startsAt) - 10 * MIN - 1), "open");
    assert.equal(displayJoinState(f, Date.parse(f.startsAt) - 10 * MIN + 1), "starting_soon");
    const op = DEMO_CARDS.opera;
    assert.equal(displayJoinState(op, DEMO_NOW), "late_entry");
    assert.equal(displayJoinState(op, Date.parse(op.lateJoinUntil!)), "closed");
    assert.equal(displayJoinState({ ...f, players: 32 }, DEMO_NOW), "full");
  });

  it("the current position slot (lobby: 0; a 5-position arena moves every 12 min)", () => {
    const t = { positions: FISCHER_POSITIONS, startedAt: null, durationMinutes: 60 };
    assert.equal(currentPosition(t, DEMO_NOW).order, 0);
    const started = { ...t, startedAt: new Date(DEMO_NOW - 25 * MIN).toISOString() };
    assert.equal(currentPosition(started, DEMO_NOW).order, 2);
  });
});

describe("list", () => {
  it("default tab and the tab parser", () => {
    assert.equal(defaultTab({ live: 1, upcoming: 3, finished: 2 }), "live");
    assert.equal(defaultTab({ live: 0, upcoming: 3, finished: 2 }), "upcoming");
    assert.equal(defaultTab(undefined), "upcoming");
    assert.equal(parseTab("finished"), "finished");
    assert.equal(parseTab("bogus"), null);
  });

  it("merges my registrations by slug and inserts an unlisted invite-only tournament into its tab", () => {
    const invite = { ...DEMO_CARDS.tal, slug: "private-club-night-p9k", name: "Private Club Night", visibility: "invite" as const, startsAt: new Date(DEMO_NOW + 3 * 3_600_000).toISOString(), lobbyOpensAt: new Date(DEMO_NOW + 2 * 3_600_000).toISOString() };
    const mine = { items: [...DEMO_MINE.items, { slug: invite.slug, phase: "upcoming" as const, rank: null, score: 0, card: invite }] };
    const rows = mergeMine(demoList("upcoming"), mine.items, "upcoming", DEMO_NOW);
    assert.deepEqual(rows.map((r) => [r.card.slug, r.registered]), [
      [DEMO_CARDS.fischer.slug, true],
      [invite.slug, true],
      [DEMO_CARDS.tal.slug, false],
      [DEMO_CARDS.shirov.slug, false],
    ]);
    assert.equal(mergeMine(demoList("live"), mine.items, "live", DEMO_NOW).length, 1, "not inserted into another tab");
    assert.equal(mergeMine(demoList("live"), undefined, "live", DEMO_NOW)[0]!.registered, false, "signed out");
  });

  it("aside CTA and secondary link by phase", () => {
    assert.deepEqual(asideCta(DEMO_CARDS.opera, "live", true), { label: "Enter Arena", href: `/t/${DEMO_CARDS.opera.slug}`, kind: "enter" });
    assert.equal(asideCta(DEMO_CARDS.fischer, "lobby", false).label, "Open Lobby");
    assert.deepEqual(asideCta(DEMO_CARDS.tal, "upcoming", false), { label: "Join", href: `/t/${DEMO_CARDS.tal.slug}/join`, kind: "join" });
    assert.equal(asideCta(DEMO_CARDS.tal, "upcoming", true).label, "Open Lobby");
    assert.equal(asideCta(DEMO_CARDS.kasparov, "finished", true).href, `/t/${DEMO_CARDS.kasparov.slug}/results`);
    assert.equal(asideSecondary(DEMO_CARDS.opera, "live", "cmgameref00000000000000000")?.href, "/game/cmgameref00000000000000000?spectate=1");
    assert.equal(asideSecondary(DEMO_CARDS.opera, "live", null)?.href, `/t/${DEMO_CARDS.opera.slug}?view=board`);
    assert.equal(asideSecondary(DEMO_CARDS.tal, "upcoming", null), null);
  });
});

describe("join and lobby states", () => {
  it("the join card's initial state (§5.3 step 1)", () => {
    const base = { viewer: "member" as const, me: null };
    assert.equal(joinViewState({ ...base, joinState: "open" }), "default");
    assert.equal(joinViewState({ ...base, joinState: "starting_soon" }), "starting_soon");
    assert.equal(joinViewState({ ...base, joinState: "late_entry" }), "late_entry");
    assert.equal(joinViewState({ ...base, joinState: "full" }), "full");
    assert.equal(joinViewState({ ...base, joinState: "closed" }), "closed");
    assert.equal(joinViewState({ ...base, joinState: "cancelled" }), "not_found");
    assert.equal(joinViewState({ ...base, joinState: "not_found" }), "not_found");
    assert.equal(joinViewState({ joinState: "open", viewer: "lapsed", me: null }), "paywalled");
    assert.equal(joinViewState({ joinState: "open", viewer: "trial_eligible", me: null }), "trial");
    assert.equal(joinViewState({ joinState: "open", viewer: "signed_out", me: null }), "signed_out");
    assert.equal(joinViewState({ joinState: "full", viewer: "member", me: { participant: true } }), "joined", "already in beats full");
  });

  it("lobby states", () => {
    assert.equal(lobbyViewState(null, false), "not_joined");
    assert.equal(lobbyViewState({ participant: true, isHost: false }, false), "joined");
    assert.equal(lobbyViewState({ participant: true, isHost: true }, false), "host");
    assert.equal(lobbyViewState({ participant: false, isHost: true }, false), "host", "an admin host who has not joined");
    assert.equal(lobbyViewState({ participant: true, isHost: true }, true), "started");
    assert.equal(snapshotFixture("lobby").tournament.positions.length, 5);
  });
});

describe("the invite paste dialog", () => {
  it("accepts a full URL, a join path, a share link or a bare code; refuses the rest", () => {
    assert.equal(inviteTarget("https://playchess.tech/t/sunday-fischer-cup-7q2/join?c=7q2k-x9md&i=Ab3dE9.K7M2QX"), "/t/sunday-fischer-cup-7q2/join?c=7Q2KX9MD&i=Ab3dE9.K7M2QX");
    assert.equal(inviteTarget("/t/sunday-fischer-cup-7q2"), "/t/sunday-fischer-cup-7q2/join");
    assert.equal(inviteTarget("https://playchess.tech/join-tournament/7Q2KX9MD?i=Ab3dE9.K7M2QX"), "/join-tournament/7Q2KX9MD?i=Ab3dE9.K7M2QX");
    assert.equal(inviteTarget("  7q2k x9md "), "/join-tournament/7Q2KX9MD");
    assert.equal(inviteTarget("https://evil.example/t/tal-attack-night-x4p/join"), "/t/tal-attack-night-x4p/join", "the host is ignored: only a same-site path comes out");
    assert.equal(inviteTarget(""), null);
    assert.equal(inviteTarget("hello"), null);
    assert.equal(inviteTarget("/admin"), null);
    assert.equal(inviteTarget("/join-tournament/ILOU"), null);
  });
  it("autojoin", () => {
    assert.equal(withAutojoin("/t/x/join?c=7Q2KX9MD"), "/t/x/join?c=7Q2KX9MD&autojoin=1");
    assert.equal(withAutojoin("/t/x/join"), "/t/x/join?autojoin=1");
  });
});
