import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allRewrites } from "../../config/rewrites/index.mjs";
import type { DestinationKey } from "../shell/types";
import {
  DESTINATIONS,
  backTarget,
  brandHref,
  childrenOf,
  destinationChords,
  hidesTabBar,
  currentDestinations,
  currentFromKey,
  destination,
  enabledDestinations,
  isSubnavItemCurrent,
  subnavFor,
  tabBarDestinations,
  trialLabel,
  visibleKeys,
  type ShellMode,
  // P10
  accountMenuItemsV3,
  chordOf,
  destinationHref,
  hrefOf,
  matchOf,
  membershipHref,
  topLevelDestinations,
} from "./destinations";

const me = { referenceId: "ref" };
const keys = (s: Set<DestinationKey>) => [...s].sort();

test("the enabled set is exactly play, tournaments, learn, legends, openings, profile", () => {
  assert.deepEqual(
    enabledDestinations()
      .map((d) => d.key)
      .sort(),
    ["learn", "legends", "openings", "play", "profile", "tournaments"],
  );
  assert.deepEqual(
    tabBarDestinations().map((d) => d.key),
    ["play", "learn", "profile"],
  );
});

test("hidden destinations carry no chord that the shell registers", () => {
  for (const d of DESTINATIONS.filter((x) => !x.enabled)) {
    assert.equal(currentDestinations(d.href(me), me).has(d.key), false, `${d.key} must never be current`);
  }
});

test("matching follows path segments exactly", () => {
  assert.deepEqual(keys(currentDestinations("/tournament/abc", me)), ["play", "tournaments"]);
  assert.deepEqual(keys(currentDestinations("/join-tournament/x", me)), ["play", "tournaments"]);
  // P12: the v3 tournament pages (`/t/<slug>`, its join and results) are Tournaments; `/t` alone and `/tx` are not.
  assert.deepEqual(keys(currentDestinations("/t/sunday-fischer-cup-4yp", me)), ["play", "tournaments"]);
  assert.deepEqual(keys(currentDestinations("/t/sunday-fischer-cup-4yp/results", me)), ["play", "tournaments"]);
  assert.deepEqual(keys(currentDestinations("/t", me)), []);
  assert.deepEqual(keys(currentDestinations("/tx/abc", me)), []);
  assert.deepEqual(keys(currentDestinations("/join/x", me)), ["play"]);
  assert.deepEqual(keys(currentDestinations("/profile/other", me)), []);
  assert.deepEqual(keys(currentDestinations("/profile/ref", me)), ["profile"]);
  assert.deepEqual(keys(currentDestinations("/playlist", me)), []);
  assert.deepEqual(keys(currentDestinations("/play", me)), ["play"]);
  assert.deepEqual(keys(currentDestinations("/play/", me)), ["play"]);
  assert.deepEqual(keys(currentDestinations("/queue?time=300", me)), ["play"]);
  assert.deepEqual(keys(currentDestinations("/legends/morphy", me)), ["learn", "legends"]);
  assert.deepEqual(keys(currentDestinations("/openings", me)), ["learn", "openings"]);
  assert.deepEqual(keys(currentDestinations("/legendsx", me)), []);
});

test("currentFromKey adds the parent and ignores hidden keys", () => {
  assert.deepEqual(keys(currentFromKey("tournaments")), ["play", "tournaments"]);
  assert.deepEqual(keys(currentFromKey("legends")), ["learn", "legends"]);
  assert.deepEqual(keys(currentFromKey("home")), []);
  assert.deepEqual(keys(currentFromKey(null)), []);
});

test("subnavFor play and learn", () => {
  const play = subnavFor(currentDestinations("/play", me));
  assert.equal(play?.group, "play");
  assert.equal(play?.label, "Play sections");
  assert.deepEqual(
    play?.items.map((d) => d.key),
    ["play", "tournaments"],
  );
  const learn = subnavFor(currentDestinations("/openings/x", me));
  assert.equal(learn?.group, "learn");
  assert.equal(learn?.label, "Learn sections");
  assert.deepEqual(
    learn?.items.map((d) => d.key),
    ["legends", "openings"],
  );
  assert.equal(subnavFor(currentDestinations("/profile/ref", me)), null);
});

test("the SubNav Play item is current only when Tournaments isn't", () => {
  const onPlay = currentDestinations("/play", me);
  const onTournaments = currentDestinations("/tournaments", me);
  assert.equal(isSubnavItemCurrent("play", onPlay), true);
  assert.equal(isSubnavItemCurrent("play", onTournaments), false);
  assert.equal(isSubnavItemCurrent("tournaments", onTournaments), true);
});

test("backTarget for every detail pattern", () => {
  const back = (p: string) => backTarget(p, me);
  assert.deepEqual(back("/tournament/abc"), { key: "tournaments", href: "/tournaments", label: "Tournaments" });
  assert.deepEqual(back("/join-tournament/abc"), { key: "tournaments", href: "/tournaments", label: "Tournaments" });
  assert.deepEqual(back("/t/sunday-fischer-cup-4yp"), { key: "tournaments", href: "/tournaments", label: "Tournaments" });
  assert.deepEqual(back("/t/sunday-fischer-cup-4yp/join"), { key: "tournaments", href: "/tournaments", label: "Tournaments" });
  assert.deepEqual(back("/legends/morphy"), { key: "legends", href: "/legends", label: "Legends" });
  assert.deepEqual(back("/openings/sicilian"), { key: "openings", href: "/openings", label: "Openings" });
  for (const p of ["/queue", "/challenge/new", "/join/abc", "/position/abc", "/profile/other", "/game/abc"]) {
    assert.deepEqual(back(p), { key: "play", href: "/play", label: "Play" }, p);
  }
  for (const p of ["/play", "/legends", "/openings", "/tournaments", "/profile/ref", "/dev/ui/shell"]) {
    assert.equal(back(p), null, p);
  }
  // regression: weakness-phone-layout-shift (P6 FIX-1): known from the path, so the first render hides the SubNav.
  for (const p of ["/train/weakness", "/train/weakness/fork"]) assert.deepEqual(back(p), { key: "train", href: "/train", label: "Train" }, p);
});

test("hidesTabBar: only a game route", () => {
  assert.equal(hidesTabBar("/game/abc"), true);
  for (const p of ["/game", "/play", "/games", "/analysis/abc", "/home", "/train", "/train/bank"]) assert.equal(hidesTabBar(p), false, p);
});

test("reachability: every enabled key in at most 2 activations, in every mode", () => {
  const enabled = enabledDestinations().map((d) => d.key);
  for (const mode of ["sidebar", "rail", "tabbar"] as ShellMode[]) {
    for (const start of enabled) {
      // Arriving at a destination's href is never a detail route.
      const seen = new Map<DestinationKey, number>([[start, 0]]);
      let frontier: DestinationKey[] = [start];
      for (let step = 1; step <= 2; step += 1) {
        const next: DestinationKey[] = [];
        for (const k of frontier) {
          const href = destination(k).href(me);
          const isDetail = backTarget(href, me) !== null;
          for (const v of visibleKeys(mode, currentDestinations(href, me), isDetail)) {
            if (!seen.has(v)) {
              seen.set(v, step);
              next.push(v);
            }
          }
        }
        frontier = next;
      }
      for (const k of enabled) assert.ok(seen.has(k), `${mode}: ${k} unreachable from ${start} in 2 steps`);
    }
  }
});

test("on a phone detail route the SubNav hides (Back shows instead)", () => {
  const current = currentDestinations("/tournament/abc", me);
  assert.equal(visibleKeys("tabbar", current, true).has("tournaments"), false);
  assert.equal(visibleKeys("tabbar", current, false).has("tournaments"), true);
  assert.equal(visibleKeys("rail", current, true).has("tournaments"), true);
});

test("trialLabel rounds up and never says 0", () => {
  assert.equal(trialLabel(5), "Trial · 5 days left");
  assert.equal(trialLabel(1), "Trial · 1 day left");
  assert.equal(trialLabel(0.2), "Trial · 1 day left");
  assert.equal(trialLabel(0), "Trial · 1 day left");
  assert.equal(trialLabel(4.1), "Trial · 5 days left");
});

// Route existence: every link the shell renders has a page. Works before and after P4a's moves.
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function pagePatterns(): RegExp[] {
  const appDir = path.join(WEB, "app");
  const files = readdirSync(appDir, { recursive: true }) as string[];
  const pages = files
    .filter((f) => /(^|[/\\])page\.tsx$/.test(f))
    .map((f) => {
      const segs = path
        .dirname(f)
        .split(/[/\\]/)
        .filter((s) => s && s !== "." && !/^\(.*\)$/.test(s))
        .map((s) =>
          /^\[\[?\.{3}.*\]\]?$/.test(s)
            ? ".+"
            : /^\[.*\]$/.test(s)
              ? "[^/]+"
              : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        );
      return segs.length ? new RegExp(`^/${segs.join("/")}$`) : /^\/$/;
    });
  // P8 (config/rewrites/p08.mjs): with LEARN_PUBLIC_V3 off (the default build) /legends, /openings, … are answered by
  // their legacy copies under /legacy/ through a beforeFiles rewrite; a URL whose rewrite target is a page has a page.
  const viaRewrite = allRewrites({}).beforeFiles
    .filter((r) => pages.some((re) => re.test(r.destination.replace(/\/:path[*+]$/, "/x"))))
    .map((r) => new RegExp(`^${r.source.replace(/\/:path\*$/, "(?:/[^/]+)*").replace(/\/:path\+$/, "(?:/[^/]+)+")}$`));
  return [...pages, ...viaRewrite];
}

test("every enabled destination href and the account links have a page", () => {
  const patterns = pagePatterns();
  const exists = (href: string) => {
    const p = href.split(/[?#]/)[0] || "/";
    return patterns.some((re) => re.test(p));
  };
  const hrefs = [
    ...enabledDestinations().map((d) => d.href(me)),
    "/help",
    "/privacy",
    "/terms",
    "/admin",
    "/challenge/new",
    "/queue",
  ];
  for (const href of hrefs) assert.ok(exists(href), `no app/**/page.tsx for ${href}`);
});

// P5 (phase-05 plan §4.8): the flag-gated destinations link to real pages once their flag is on.
test("every destination with every flag on has a page (Home, Train and its sections, Review)", () => {
  const patterns = pagePatterns();
  const exists = (href: string) => patterns.some((re) => re.test(href.split(/[?#]/)[0] || "/"));
  for (const d of enabledDestinations(ALL_ON)) assert.ok(exists(d.href(me)), `no app/**/page.tsx for ${d.key} (${d.href(me)})`);
});

test("Review (P3) is on only with review-v3: nav item, tab bar, current on /games, /review/* and /practice", () => {
  const on = { "review-v3": true } as const;
  assert.ok(!enabledDestinations().some((d) => d.key === "review"));
  assert.ok(!enabledDestinations({ "review-v3": false }).some((d) => d.key === "review"));
  assert.ok(enabledDestinations(on).some((d) => d.key === "review"));
  assert.deepEqual(
    tabBarDestinations(on).map((d) => d.key),
    ["play", "learn", "review", "profile"],
  );
  assert.equal(destination("review").href(me), "/games");
  assert.deepEqual(keys(currentDestinations("/games", me, on)), ["review"]);
  assert.deepEqual(keys(currentDestinations("/review/cm3k9x2p10007slzpqa8hd4fe", me, on)), ["review"]);
  assert.deepEqual(keys(currentDestinations("/games", me)), [], "never current with the flag off");
  assert.deepEqual(keys(currentDestinations("/reviews", me, on)), []);
  assert.deepEqual(keys(currentDestinations("/practice", me, on)), ["review"]);
  assert.deepEqual(keys(currentDestinations("/practices", me, on)), []);
});

test("a review is a full-screen detail: Back to My games, no phone tab bar", () => {
  assert.deepEqual(backTarget("/review/abc", me), { key: "review", href: "/games", label: "My Games" });
  assert.equal(hidesTabBar("/review/abc"), true);
  assert.equal(hidesTabBar("/review/abc/complete"), true);
  assert.equal(hidesTabBar("/games"), false);
  assert.equal(hidesTabBar("/game/abc"), true);
});

// regression: practice-phone-back (FIX-1): practice on phones and iPad portrait had no Back control.
test("practice is a detail with Back on phones (the game layout's top bar); the page names its origin", () => {
  assert.deepEqual(backTarget("/practice", me), { key: "review", href: "/games", label: "My Games" });
  assert.equal(backTarget("/practices", me), null);
});

// regression: review-back-wrong-target (FIX-2, review round 2). Every review sub-screen's Back said "Back to Review"
// and went to /games, so Compare on a phone had no way back to the review it came from.
test("a review's own screens go back to that review; the label names the target", () => {
  for (const sub of ["complete", "share", "legend"]) {
    assert.deepEqual(backTarget(`/review/cm3k9x2p10007slzpqa8hd4fe/${sub}`, me), {
      key: "review",
      href: "/review/cm3k9x2p10007slzpqa8hd4fe",
      label: "Review",
    });
  }
  assert.deepEqual(backTarget("/review/cm3k9x2p10007slzpqa8hd4fe/other", me), { key: "review", href: "/games", label: "My Games" });
});

// ── P5 (phase-05 plan §3.2, §4.8; WP-H): Home and Train ───────────────────────────────────────────────────────────

const ALL_ON = { "review-v3": true, home: true, train: true, weakness: true } as const;
const P5_ON = { home: true, train: true } as const;

test("Home and Train are off without their flags (no item, no tab, never current)", () => {
  for (const k of ["home", "train", "train-today", "bank", "puzzles"] as DestinationKey[]) {
    assert.ok(!enabledDestinations().some((d) => d.key === k), k);
    assert.ok(!enabledDestinations({ home: false, train: false }).some((d) => d.key === k), k);
  }
  for (const p of ["/home", "/train", "/train/bank", "/train/bank/session", "/train/puzzles", "/train/session/abc/summary"]) {
    assert.deepEqual(keys(currentDestinations(p, me)), [], p);
  }
  assert.deepEqual(keys(currentFromKey("bank")), []);
});

test("with home and train on: the six phone tabs in order, the Train sections as subs", () => {
  assert.deepEqual(
    tabBarDestinations(ALL_ON).map((d) => d.key),
    ["home", "play", "train", "learn", "review", "profile"],
  );
  assert.deepEqual(
    tabBarDestinations(P5_ON).map((d) => d.key),
    ["home", "play", "train", "learn", "profile"],
  );
  assert.deepEqual(
    childrenOf("train", P5_ON).map((d) => [d.key, d.label, d.href(me)]),
    [
      ["train-today", "Today", "/train"],
      ["bank", "Mistake Bank", "/train/bank"],
      ["puzzles", "Puzzles", "/train/puzzles"],
    ],
  );
  // Each flag switches only its own destinations on.
  assert.ok(enabledDestinations({ home: true }).some((d) => d.key === "home"));
  assert.ok(!enabledDestinations({ home: true }).some((d) => d.key === "train"));
  assert.ok(!enabledDestinations({ train: true }).some((d) => d.key === "home"));
});

// P6 (phase-06 plan §7.8; interface check §4.1): the P5 assertion "Weakness stays hidden" now holds with `weakness` off,
// and the section appears only with both `weakness` and its parent's `train` on.
test("Weakness (P6) stays hidden with `weakness` off: no destination, no section, no chord", () => {
  const p5All = { "review-v3": true, home: true, train: true } as const;
  for (const flags of [undefined, P5_ON, p5All, { ...ALL_ON, weakness: false }, { weakness: true }, { home: true, weakness: true }]) {
    const label = JSON.stringify(flags ?? {});
    for (const d of enabledDestinations(flags)) {
      assert.doesNotMatch(d.href(me), /weakness/i, `${label} ${d.key}`);
      assert.doesNotMatch(d.label, /weakness/i, `${label} ${d.key}`);
    }
    assert.equal(subnavFor(currentDestinations("/train", me, flags), flags)?.items.some((d) => /weakness/i.test(d.label)) ?? false, false, label);
    assert.equal(Object.values(destinationChords(flags)).some((h) => /weakness/.test(h)), false, label);
    assert.deepEqual(keys(currentDestinations("/train/weakness", me, flags)).includes("weakness"), false, label);
  }
  // `weakness` alone (Train off) shows nothing, not even a dangling sub.
  assert.deepEqual(childrenOf("train", { weakness: true }), []);
  assert.deepEqual(keys(currentFromKey("weakness", { weakness: true })), []);
});

test("Weakness (P6) with `train` and `weakness` on: the fourth Train section, G then W, current on its pages", () => {
  const on = { ...P5_ON, weakness: true } as const;
  const d = destination("weakness");
  assert.deepEqual([d.label, d.href(me), d.parent, d.chord, d.showInTabBar], ["Weakness Profile", "/train/weakness", "train", "g w", false]);
  assert.deepEqual(
    childrenOf("train", on).map((x) => x.key),
    ["train-today", "bank", "puzzles", "weakness"],
  );
  assert.deepEqual(
    subnavFor(currentDestinations("/train/weakness", me, on), on)?.items.map((x) => x.key),
    ["train-today", "bank", "puzzles", "weakness"],
  );
  const cur = (p: string) => keys(currentDestinations(p, me, on));
  assert.deepEqual(cur("/train/weakness"), ["train", "weakness"]);
  assert.deepEqual(cur("/train/weakness/fork"), ["train", "weakness"]);
  assert.deepEqual(cur("/train/weakness/time-pressure?tab=clock"), ["train", "weakness"]);
  assert.deepEqual(cur("/train/weaknesses"), ["train"], "only the section's own segment");
  // Today's match does not swallow the profile, and the profile's does not swallow the hub.
  assert.equal(isSubnavItemCurrent("train-today", currentDestinations("/train/weakness", me, on)), false);
  assert.equal(isSubnavItemCurrent("weakness", currentDestinations("/train", me, on)), false);
  assert.deepEqual(keys(currentFromKey("weakness", on)), ["train", "weakness"]);
  assert.equal(destinationChords(on).KeyW, "/train/weakness");
  assert.ok(!tabBarDestinations(on).some((x) => x.key === "weakness"), "a section, never a phone tab");
  assert.deepEqual(backTarget("/train/weakness", me), { key: "train", href: "/train", label: "Train" }, "known from the path (FIX-1: no post-hydration shift)");
});

test("Home and Train matching: sections by path segment, the hub owns its sessions", () => {
  const cur = (p: string) => keys(currentDestinations(p, me, P5_ON));
  assert.deepEqual(cur("/home"), ["home"]);
  assert.deepEqual(cur("/homes"), []);
  assert.deepEqual(cur("/train"), ["train", "train-today"]);
  assert.deepEqual(cur("/train/"), ["train", "train-today"]);
  assert.deepEqual(cur("/train/session/abc"), ["train", "train-today"]);
  assert.deepEqual(cur("/train/session/abc/summary?n=4"), ["train", "train-today"]);
  assert.deepEqual(cur("/train/bank"), ["bank", "train"]);
  assert.deepEqual(cur("/train/bank?view=all&theme=fork"), ["bank", "train"]);
  assert.deepEqual(cur("/train/bank/session?plan=1"), ["bank", "train"]);
  assert.deepEqual(cur("/train/puzzles?theme=pin"), ["puzzles", "train"]);
  assert.deepEqual(cur("/trainer"), []);
  assert.deepEqual(keys(currentFromKey("bank", P5_ON)), ["bank", "train"]);
  assert.deepEqual(keys(currentFromKey("home", P5_ON)), ["home"]);
});

test("subnavFor train: Today, Mistake Bank, Puzzles; each item current on its own pages", () => {
  const sub = subnavFor(currentDestinations("/train/bank", me, P5_ON));
  assert.equal(sub?.group, "train");
  assert.equal(sub?.label, "Train sections");
  assert.deepEqual(
    sub?.items.map((d) => d.key),
    ["train-today", "bank", "puzzles"],
  );
  const onBank = currentDestinations("/train/bank", me, P5_ON);
  assert.equal(isSubnavItemCurrent("bank", onBank), true);
  assert.equal(isSubnavItemCurrent("train-today", onBank), false);
  assert.equal(isSubnavItemCurrent("train-today", currentDestinations("/train", me, P5_ON)), true);
  assert.equal(subnavFor(currentDestinations("/home", me, P5_ON)), null);
});

test("the runners and a summary go back to Train and hide the phone tab bar; the hub and the bank are top-level", () => {
  const train = { key: "train", href: "/train", label: "Train" };
  assert.deepEqual(backTarget("/train/bank/session?s=abc", me), train);
  assert.deepEqual(backTarget("/train/puzzles", me), train);
  assert.deepEqual(backTarget("/train/puzzles?theme=fork", me), train);
  assert.deepEqual(backTarget("/train/session/abc/summary", me), train);
  assert.deepEqual(backTarget("/train/session/abc", me), train);
  for (const p of ["/train", "/train/bank", "/home", "/train/session"]) assert.equal(backTarget(p, me), null, p);
  assert.equal(hidesTabBar("/train/bank/session"), true);
  assert.equal(hidesTabBar("/train/bank/session?card=m_x"), true);
  assert.equal(hidesTabBar("/train/puzzles"), true);
  assert.equal(hidesTabBar("/train/session/abc/summary"), false, "the summary keeps the tab bar");
});

test("chords: G P and G L always; G R with review-v3; G H → /home and G M → the Mistake Bank with home / train", () => {
  assert.deepEqual(destinationChords(), { KeyP: "/play", KeyL: "/legends" });
  assert.deepEqual(destinationChords({ "review-v3": true }), { KeyP: "/play", KeyL: "/legends", KeyR: "/games" });
  assert.deepEqual(destinationChords(ALL_ON), {
    KeyH: "/home",
    KeyP: "/play",
    KeyM: "/train/bank",
    KeyW: "/train/weakness",
    KeyL: "/legends",
    KeyR: "/games",
  });
  assert.deepEqual(destinationChords({ ...ALL_ON, weakness: false }), { KeyH: "/home", KeyP: "/play", KeyM: "/train/bank", KeyL: "/legends", KeyR: "/games" });
  assert.equal(destination("bank").chord, "g m", "V3Shortcuts: Go to Mistake Bank G M");
  assert.equal(destination("home").chord, "g h");
  assert.equal(destination("train").chord, undefined, "P5 moved G M from Train to the Mistake Bank");
  // One chord per key among every destination.
  const used = DESTINATIONS.flatMap((d) => (d.chord ? [d.chord] : []));
  assert.equal(new Set(used).size, used.length);
});

test("the logo goes to /home with home on, to /play before", () => {
  assert.equal(brandHref(), "/play");
  assert.equal(brandHref({ home: false }), "/play");
  assert.equal(brandHref({ home: true }), "/home");
  assert.equal(brandHref({ train: true }), "/play");
});

test("reachability with every flag on: every enabled key in at most 2 activations, in every mode", () => {
  const enabled = enabledDestinations(ALL_ON).map((d) => d.key);
  for (const mode of ["sidebar", "rail", "tabbar"] as ShellMode[]) {
    for (const start of enabled) {
      const seen = new Map<DestinationKey, number>([[start, 0]]);
      let frontier: DestinationKey[] = [start];
      for (let step = 1; step <= 2; step += 1) {
        const next: DestinationKey[] = [];
        for (const k of frontier) {
          const href = destination(k).href(me);
          const isDetail = backTarget(href, me) !== null;
          for (const v of visibleKeys(mode, currentDestinations(href, me, ALL_ON), isDetail, ALL_ON)) {
            if (!seen.has(v)) {
              seen.set(v, step);
              next.push(v);
            }
          }
        }
        frontier = next;
      }
      for (const k of enabled) assert.ok(seen.has(k), `${mode}: ${k} unreachable from ${start} in 2 steps`);
    }
  }
});

// ── P10 (phase-10 plan §3.1 destinations row, §13 WP0 0.4): Settings, Profile and Membership with `account-v3` ──────────
const V3 = { "account-v3": true } as const;
const meV3 = { referenceId: "ref", username: "knightowl_88" };

test("account-v3 off: Settings hidden, Profile and Membership exactly as before, no G U / G S", () => {
  for (const flags of [undefined, {}, { "account-v3": false }, ALL_ON]) {
    assert.equal(enabledDestinations(flags).some((d) => d.key === "settings"), false);
    assert.equal(destinationHref(destination("profile"), meV3, { flags }), "/profile/ref");
    assert.equal(membershipHref(meV3, false, flags), "/profile/ref#membership");
    assert.equal(keys(currentDestinations("/settings", meV3, flags)).includes("settings"), false);
    assert.equal(keys(currentDestinations("/u/knightowl_88", meV3, flags)).includes("profile"), false);
    assert.equal(keys(currentDestinations("/@knightowl_88", meV3, flags)).includes("profile"), false);
    assert.deepEqual(keys(currentDestinations("/profile/ref", meV3, flags)).includes("profile"), true);
    const chords = destinationChords(flags);
    assert.equal(chords.KeyU, undefined);
    assert.equal(chords.KeyS, undefined);
  }
  assert.equal(membershipHref(meV3), "/profile/ref#membership");
  assert.equal(membershipHref(meV3, true, V3), "#membership", "demo routes keep the hash");
});

test("account-v3 on: Settings top-level (not in the tab bar), Profile → /@{username}, Membership → /settings/membership", () => {
  const top = topLevelDestinations(V3).map((d) => d.key);
  assert.ok(top.includes("settings"));
  assert.deepEqual(tabBarDestinations(V3).map((d) => d.key), ["play", "learn", "profile"]);
  assert.equal(destinationHref(destination("settings"), meV3, { flags: V3 }), "/settings");
  assert.equal(destinationHref(destination("profile"), meV3, { flags: V3 }), "/@knightowl_88");
  assert.equal(destinationHref(destination("profile"), { referenceId: "ref" }, { flags: V3 }), "/profile", "no username yet → /profile (307 to /@me)");
  assert.equal(hrefOf(destination("profile"), { referenceId: "ref", username: "a b" }, V3), "/@a%20b");
  assert.equal(destinationHref(destination("profile"), meV3, { flags: V3, demo: true }), "#profile");
  assert.equal(destinationHref(destination("settings"), meV3, { flags: V3, preview: true }), "#settings");
  assert.equal(membershipHref(meV3, false, V3), "/settings/membership");
});

test("account-v3 on: current on every profile URL and under /settings", () => {
  for (const p of ["/u/knightowl_88", "/u/someone", "/@knightowl_88", "/@someone/", "/profile", "/profile/edit", "/profile/ref"]) {
    assert.ok(currentDestinations(p, meV3, V3).has("profile"), p);
  }
  for (const p of ["/user", "/@a/b", "/profiles", "/play"]) assert.equal(currentDestinations(p, meV3, V3).has("profile"), false, p);
  for (const p of ["/settings", "/settings/board", "/settings/connected", "/settings/membership"]) {
    assert.deepEqual(keys(currentDestinations(p, meV3, V3)), ["settings"], p);
  }
  assert.equal(currentDestinations("/settingsx", meV3, V3).has("settings"), false);
  assert.ok(matchOf(destination("profile"), "/@x", meV3, V3));
  assert.equal(matchOf(destination("profile"), "/@x", meV3), false);
});

test("account-v3 on: chords G U → the own profile and G S → Settings, next to the others; still one chord per key", () => {
  assert.deepEqual(destinationChords(V3), { KeyP: "/play", KeyL: "/legends", KeyU: "/profile", KeyS: "/settings" });
  assert.deepEqual(destinationChords({ ...ALL_ON, ...V3 }), {
    KeyH: "/home",
    KeyP: "/play",
    KeyM: "/train/bank",
    KeyW: "/train/weakness",
    KeyL: "/legends",
    KeyR: "/games",
    KeyU: "/profile",
    KeyS: "/settings",
  });
  assert.equal(chordOf(destination("profile")), undefined);
  assert.equal(chordOf(destination("profile"), V3), "g u");
  assert.equal(chordOf(destination("settings"), V3), "g s");
  const used = DESTINATIONS.flatMap((d) => [chordOf(d, { ...ALL_ON, ...V3 })].filter((c): c is string => Boolean(c)));
  assert.equal(new Set(used).size, used.length);
});

test("account-v3 account menu: Settings, Membership (/settings/membership, no hash scroll), Connected first; the rest in order", () => {
  const scroll = () => undefined;
  type Item = { id: string; href?: string; afterClose?: () => void };
  const items: Item[] = [
    { id: "membership", href: "/profile/ref#membership", afterClose: scroll },
    { id: "billing" },
    { id: "connected", href: "/settings/connected" },
    { id: "account" },
    { id: "theme" },
    { id: "help", href: "/help" },
    { id: "signout" },
  ];
  const settings: Item = { id: "settings" };
  const out = accountMenuItemsV3(items, settings);
  assert.deepEqual(out.map((i) => i.id), ["settings", "membership", "connected", "billing", "account", "theme", "help", "signout"]);
  assert.equal(out[0]!.href, "/settings");
  assert.equal(out[1]!.href, "/settings/membership");
  assert.equal(out[1]!.afterClose, undefined);
  assert.equal(out[2]!.href, "/settings/connected");
  // verify-2 UI N13: "Account" opens Settings › Account (a link), not Clerk's profile modal.
  assert.equal(out[4]!.href, "/settings/account");
  assert.equal((out[4] as { run?: unknown }).run, undefined);
  // Without import-v3 the menu has no Connected Accounts item; nothing invents one (the page 404s without the flag).
  assert.deepEqual(accountMenuItemsV3(items.filter((i) => i.id !== "connected"), settings).map((i) => i.id), ["settings", "membership", "billing", "account", "theme", "help", "signout"]);
  // Demo routes keep hashes, and a second pass does not duplicate Settings.
  const demo = accountMenuItemsV3(items, settings, true);
  assert.deepEqual([demo[0]!.href, demo[1]!.href], ["#settings", "/profile/ref#membership"]);
  assert.equal(accountMenuItemsV3(out, settings).filter((i) => i.id === "settings").length, 1);
});
