// Plan §12.1 lib/navigation/return-to.test.ts: the §11 open-redirect attack strings, the allow-list, stripped params,
// the length cap and double encoding; resolveReturnTargetWith() for each §8.3 pattern with mocked loaders (private
// paths never call a loader and never return a FEN; `kind` is never game or tournament; unknown slugs → null).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_RETURN_BOARD,
  RETURN_PATH_MAX,
  parseAppPath,
  resolveReturnTargetWith,
  returnBannerParts,
  returnPathFromParam,
  returnTargetPath,
  safeReturnPath,
  type ReturnTargetLoaders,
} from "./return-to";

/** The §11 list (10) plus double encoding and a CR/LF header injection: 12 attack strings. */
const ATTACK_STRINGS: readonly string[] = [
  "//evil.com",
  "/\\evil.com",
  "/%2F%2Fevil.com",
  "/%5Cevil",
  "/\tevil",
  "javascript:alert(1)",
  "https://evil.com",
  "/@evil.com",
  "/sign-in?redirect_url=/sign-in?redirect_url=/sign-in",
  `/play/${"a".repeat(600)}`,
  "/%252F%252Fevil.com",
  "/home%0D%0ALocation:%20https://evil.com",
];

describe("safeReturnPath (plan §8.2)", () => {
  it("rejects the 12 attack strings", () => {
    assert.equal(ATTACK_STRINGS.length, 12);
    for (const s of ATTACK_STRINGS) assert.equal(safeReturnPath(s), null, JSON.stringify(s));
  });

  it("rejects more tricks: protocol-relative variants, colons, stray @, whitespace, control characters", () => {
    for (const s of [
      "",
      " /home",
      "/home ",
      "\\\\evil.com",
      "/\\/evil.com",
      "/%2f%2fevil.com",
      "/%09/evil.com",
      "/javascript:alert(1)",
      "/evil.com@attacker",
      "/home\u0000",
      "/home\u007f",
      "/%E0%A4%A",
      "home",
      "?redirect_url=/home",
    ]) {
      assert.equal(safeReturnPath(s), null, JSON.stringify(s));
    }
    for (const v of [null, undefined, 42, {}, ["/home"]]) assert.equal(safeReturnPath(v), null);
  });

  it("never allows the auth, api, dev or admin paths", () => {
    for (const s of ["/sign-in", "/sign-in/factor-two", "/sign-up", "/sign-up/verify", "/reset-password", "/sso-callback", "/api/me", "/dev/ui", "/admin", "/admin/users", "/", "/about", "/too-many-requests"]) {
      assert.equal(safeReturnPath(s), null, s);
    }
  });

  it("matches the allow-list at a segment boundary", () => {
    for (const s of ["/home", "/play", "/play/legend/kasparov-topalov-1999", "/train/bank", "/review/abc", "/u/martin", "/@martin_k", "/t/spring-open", "/position/clx1", "/help", "/blog/how-we-grade"]) {
      assert.equal(safeReturnPath(s), s, s);
    }
    for (const s of ["/playground", "/homes", "/trainer", "/home-x", "/helpdesk", "/@", "/@a.b"]) assert.equal(safeReturnPath(s), null, s);
  });

  it("keeps query and hash, strips checkout/status/subscription_id/email/redirect_url", () => {
    assert.equal(safeReturnPath("/games?result=loss&tc=rapid#top"), "/games?result=loss&tc=rapid#top");
    assert.equal(
      safeReturnPath("/play?tab=bot&checkout=success&status=active&subscription_id=sub_1&email=a%40b.c&redirect_url=%2Fhome"),
      "/play?tab=bot",
    );
    assert.equal(safeReturnPath("/home?redirect_url=//evil.com"), "/home");
  });

  it("normalises dot segments and keeps an encoded query value", () => {
    assert.equal(safeReturnPath("/a/../play"), "/play");
    assert.equal(safeReturnPath("/games?q=queen%20sac"), "/games?q=queen%20sac");
  });

  it("caps the length at 512 characters", () => {
    const ok = `/play/${"a".repeat(RETURN_PATH_MAX - 6)}`;
    assert.equal(ok.length, RETURN_PATH_MAX);
    assert.equal(safeReturnPath(ok), ok);
    assert.equal(safeReturnPath(`${ok}a`), null);
  });

  it("parseAppPath is the core without the allow-list", () => {
    assert.equal(parseAppPath("/about")?.pathname, "/about");
    assert.equal(parseAppPath("/dev/ui/data")?.pathname, "/dev/ui/data");
    assert.equal(parseAppPath("//evil.com"), null);
  });

  it("returnTargetPath drops query and hash", () => {
    assert.equal(returnTargetPath("/play/legend/x?utm=1#m"), "/play/legend/x");
    assert.equal(returnTargetPath("/play/legend/x"), "/play/legend/x");
  });
});

type Calls = { position: string[]; legend: string[]; opening: string[] };

function loaders(): { loaders: ReturnTargetLoaders; calls: Calls } {
  const calls: Calls = { position: [], legend: [], opening: [] };
  return {
    calls,
    loaders: {
      async position(slug) {
        calls.position.push(slug);
        if (slug !== "kasparov-topalov-1999") return null;
        return {
          white: "Garry Kasparov",
          black: "Veselin Topalov",
          event: "Wijk aan Zee",
          year: 1999,
          fen: DEFAULT_RETURN_BOARD.fen,
          sideToMove: "w",
          lastMove: "23…Qd6",
        };
      },
      async legend(slug) {
        calls.legend.push(slug);
        return slug === "kasparov" ? { name: "Garry Kasparov" } : null;
      },
      async opening(slug) {
        calls.opening.push(slug);
        return slug === "c20-kings-pawn" ? { eco: "C20", name: "King's Pawn Game", fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", userColor: "w" } : null;
      },
    },
  };
}

describe("returnPathFromParam (Clerk's absolute redirect_url, plan §5.3)", () => {
  it("a same-host absolute URL becomes its safe path; a path is safeReturnPath", () => {
    assert.equal(returnPathFromParam("http://localhost:4100/play/legend/garry-kasparov-veselin-topalov-1999", "localhost:4100"), "/play/legend/garry-kasparov-veselin-topalov-1999");
    assert.equal(returnPathFromParam("https://Replay.Example/games?result=loss#top", "replay.example"), "/games?result=loss#top");
    assert.equal(returnPathFromParam("https://replay.example/play?checkout=success&tab=bot", "replay.example"), "/play?tab=bot");
    assert.equal(returnPathFromParam("/train", "replay.example"), "/train");
    assert.equal(returnPathFromParam("/train", null), "/train");
  });

  it("another host, credentials, a missing host, unsafe paths and other schemes are refused", () => {
    for (const [raw, host] of [
      ["https://evil.example/train", "replay.example"],
      ["https://replay.example.evil.example/train", "replay.example"],
      ["https://replay.example:444/train", "replay.example"],
      ["https://user:pw@replay.example/train", "replay.example"],
      ["https://replay.example/train", null],
      ["https://replay.example/train", undefined],
      ["https://replay.example/admin", "replay.example"],
      ["https://replay.example/sign-in?redirect_url=/home", "replay.example"],
      ["https://replay.example//evil.com", "replay.example"],
      ["javascript:alert(1)", "replay.example"],
      ["https://", "replay.example"],
    ] as const) {
      assert.equal(returnPathFromParam(raw, host), null, `${raw} @ ${host}`);
    }
    for (const s of ATTACK_STRINGS) assert.equal(returnPathFromParam(s, "replay.example"), null, JSON.stringify(s));
  });
});

describe("resolveReturnTargetWith (plan §8.3, D23)", () => {
  it("legend positions: /play/legend, /legends/positions and today's /position, with board and detail", async () => {
    for (const path of ["/play/legend/kasparov-topalov-1999", "/legends/positions/kasparov-topalov-1999", "/position/kasparov-topalov-1999"]) {
      const { loaders: l } = loaders();
      assert.deepEqual(await resolveReturnTargetWith(path, l), {
        kind: "legend_position",
        verb: "play",
        label: "Garry Kasparov vs Veselin Topalov",
        detail: "Wijk aan Zee 1999 · White to move after 23…Qd6",
        fen: DEFAULT_RETURN_BOARD.fen,
        orientation: "white",
      });
    }
  });

  it("legend and opening rows", async () => {
    const { loaders: l } = loaders();
    assert.deepEqual(await resolveReturnTargetWith("/legends/kasparov", l), { kind: "legend", verb: "open", label: "Garry Kasparov" });
    const opening = await resolveReturnTargetWith("/openings/c20-kings-pawn", l);
    assert.equal(opening?.kind, "opening");
    assert.equal(opening?.label, "C20 King's Pawn Game");
    assert.ok(opening?.fen);
  });

  it("private resources: fixed labels, no loader call, no FEN, never kind game or tournament", async () => {
    const { loaders: l, calls } = loaders();
    const game = await resolveReturnTargetWith("/game/cabc123", l);
    const review = await resolveReturnTargetWith("/review/cabc123?ply=12", l);
    const t = await resolveReturnTargetWith("/t/spring-open", l);
    const t2 = await resolveReturnTargetWith("/tournament/xyz", l);
    assert.deepEqual(game, { kind: "page", verb: "open", label: "your game" });
    assert.deepEqual(review, { kind: "page", verb: "review", label: "your game" });
    assert.deepEqual(t, { kind: "page", verb: "join", label: "a tournament" });
    assert.deepEqual(t2, t);
    for (const r of [game, review, t, t2]) {
      assert.equal(r?.fen, undefined);
      assert.ok(r?.kind !== ("game" as string) && r?.kind !== ("tournament" as string));
    }
    assert.deepEqual(calls, { position: [], legend: [], opening: [] });
  });

  it("static page labels", async () => {
    const { loaders: l, calls } = loaders();
    assert.deepEqual(await resolveReturnTargetWith("/home", l), { kind: "page", verb: "open", label: "Home" });
    assert.deepEqual(await resolveReturnTargetWith("/train", l), { kind: "page", verb: "open", label: "Today's training" });
    assert.deepEqual(await resolveReturnTargetWith("/train/bank", l), { kind: "page", verb: "open", label: "your Mistake Bank" });
    assert.deepEqual(await resolveReturnTargetWith("/games", l), { kind: "page", verb: "open", label: "your games" });
    assert.deepEqual(await resolveReturnTargetWith("/settings/connected", l), { kind: "page", verb: "open", label: "Settings" });
    assert.deepEqual(await resolveReturnTargetWith("/pricing", l), { kind: "page", verb: "open", label: "Pricing" });
    assert.deepEqual(calls, { position: [], legend: [], opening: [] });
  });

  it("unknown slugs, P9 paths and unlisted paths → null; the query string is ignored", async () => {
    const { loaders: l, calls } = loaders();
    assert.equal(await resolveReturnTargetWith("/play/legend/nope", l), null);
    assert.equal(await resolveReturnTargetWith("/legends/nobody", l), null);
    assert.equal(await resolveReturnTargetWith("/openings/zzz", l), null);
    assert.equal(await resolveReturnTargetWith("/join/abc123", l), null);
    assert.equal(await resolveReturnTargetWith("/s/abc123", l), null);
    assert.equal(await resolveReturnTargetWith("/blog/post", l), null);
    assert.equal(await resolveReturnTargetWith("/u/martin", l), null);
    assert.deepEqual(calls.position, ["nope"]);
    const a = await resolveReturnTargetWith("/play/legend/kasparov-topalov-1999?utm=1", l);
    const b = await resolveReturnTargetWith("/play/legend/kasparov-topalov-1999", l);
    assert.deepEqual(a, b);
  });

  it("odd slugs never reach a loader", async () => {
    const { loaders: l, calls } = loaders();
    assert.equal(await resolveReturnTargetWith("/play/legend/a.b", l), null);
    assert.equal(await resolveReturnTargetWith("/legends/%27", l), null);
    assert.deepEqual(calls, { position: [], legend: [], opening: [] });
  });

  it("banner sentence by verb", () => {
    assert.deepEqual(returnBannerParts({ verb: "play", label: "Kasparov vs Topalov" }), {
      lead: "Sign in to play",
      label: "Kasparov vs Topalov",
      tail: ". You'll come back to it after.",
    });
    assert.equal(returnBannerParts({ verb: "open", label: "x" }).lead, "Sign in to open");
    assert.equal(returnBannerParts({ verb: "review", label: "x" }).lead, "Sign in to see");
    assert.equal(returnBannerParts({ verb: "join", label: "x" }).lead, "Sign in to join");
  });
});
