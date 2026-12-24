# 09 · Learn: native build spec

Legends, legend positions, legend practice games, narrated lessons (guess-the-move), openings, drills, progress and search, for the iOS (SwiftUI) and Android (Compose) apps.

Read from the code on branch `native-apps`, 2026-12-24. Where a phase plan and the code differ, this file follows the code. Lines marked **NATIVE** are recommendations for the apps; everything else describes what the web or API does today.

Path prefixes used in citations:

| Prefix | Path |
|---|---|
| `WEB/` | `apps/web/` |
| `CT/` | `packages/contracts/src/http/` |
| `LRNP/` | `apps/web/app/(marketing)/(learn)/` |
| `TR/` | `packages/chess-training/src/` |
| `GC/` | `packages/game-core/src/` |

Contents: [1 Summary](#1-what-to-know-first) · [2 Access](#2-access-visitor-kinds-and-switches) · [3 API that exists](#3-api-that-exists) · [4 API to add](#4-backend-changes-for-native) · [5 Screens](#5-screens) · [6 Legend practice game](#6-legend-practice-game) · [7 Search](#7-search) · [8 Assets](#8-assets-and-licences) · [9 Offline, cache, deep links](#9-offline-cache-and-deep-links) · [10 Telemetry](#10-telemetry) · [11 Open points](#11-open-points)

---

## 1. What to know first

1. **The public catalogue has JSON endpoints; the detail pages do not.** Lists of legends, positions and openings, one position and one opening are covered. **Legend detail, the learning path, and the whole lesson payload are rendered on the server from the database with no JSON.** Without N1–N3 (section 4) the app cannot show a legend page or play a lesson.
2. **Lesson and practice rules run on the device.** The server stores events and results; it does not judge moves. The state machine in section 5.7 must be ported exactly, because the server recomputes stars from the same rule.
3. **Everything for members sits behind the per-user flag `learn-v3`** (default false, `WEB/lib/flags/registry/p08.ts:13`). While it is off, LRN-1/2/3 answer 404 and a legend game answers 400.
4. **There is one authored lesson** (`WEB/content/lessons/morphy-opera-game.json`) **and none is published on dev**: every `lessonsCount` was 0 on 2026-12-24. Every lesson screen needs a good empty state on day one.
5. **There are no portraits.** `WEB/content/legends/portraits.json` is `[]`; `portrait` is null for every legend. Initials discs are the real design today, not a fallback.
6. **Never show the legend's move early.** No public response contains it. It is revealed only when a practice game completes (section 6.6). Lessons are exempt: the payload ships whole, but the UI must not show moves after the current ply.

---

## 2. Access: visitor kinds and switches

### 2.1 Visitor kinds

The web derives four kinds from a cookie hint (`WEB/lib/auth/client-hint.ts`, `WEB/components/learn/useVisitor.ts`). Native derives them from its Clerk session and `GET /api/me`.

| Kind | Meaning | CTA label (`WEB/components/learn/MemberCta.tsx:38-69`) | Web target |
|---|---|---|---|
| `out` | signed out | "Start 7-day Free Trial" | sign-up, then back to the screen |
| `none` | signed in, never a member | "Start 7-day Free Trial" | `/pricing?reason=required` |
| `lapsed` | was a member | "Renew · $5/month" | `/pricing?reason=ended` |
| `member` | trial or paid | the screen's own label | the action |

**NATIVE:** out → sign-in sheet that returns to the same screen; none and lapsed → the app's paywall. The labels above contain a price and a trial claim. They must come from the store product once in-app purchase is decided (see the membership spec), so keep them in one place.

### 2.2 Who can do what

| Screen | Signed out | Signed in, not a member | Member |
|---|---|---|---|
| Legends, legend detail | yes | yes | yes, plus lesson progress "· 2 of 5" |
| Legend positions, position detail | yes | yes | yes, plus Play |
| Openings, opening detail, ECO | yes | yes | yes, plus "Play This Opening" |
| Opening drill | yes, full drill, not saved | yes, not saved | yes, saved to the review queue |
| Both guides | yes | yes | yes |
| Lesson player, lesson complete | no | no (402) | yes, with `learn-v3` |
| Legend practice game | no | no (402) | yes, with `learn-v3` |
| Search | `GET /api/search` | `GET /api/me/search` | `GET /api/me/search` |

### 2.3 Switches

| Switch | Kind | Off means |
|---|---|---|
| `learn-v3` | per-user flag, readable at `GET /api/me` → `flags["learn-v3"]` (`CT/me.ts:96`) | LRN-1/2/3 → 404; `LEGEND_BOT` create → 400 `validation_failed`, `details.reason="mode_not_available"` |
| `NEXT_PUBLIC_PUBLIC_V3` | build env of the web app | `/api/search`, `/api/me/search` → 404 (`WEB/lib/p11/api-gate.ts`) |
| `LEARN_PUBLIC_V3` | build env of the web app | only web pages; it does not affect the catalogue API |

**NATIVE:** when `flags["learn-v3"]` is false for a member, hide lessons and the Play buttons of legend positions, and show nothing that ends in a 404. Do not show a paywall to a member.

---

## 3. API that exists

Envelope: `{"data": …, "meta"?: …}`; errors `{"error":{code,message,fields?,details?,retryAfterSec?,requestId}}`. The other analysis files cover auth headers. `Slug` = `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, at most 100 characters. `Ref` = `/^c[a-z0-9]{20,31}$/`.

### 3.1 Public catalogue

All are `auth: public`, sent through the CDN for 3,600 s with a further day of stale-while-revalidate (`CT/registry/catalog.ts:33`). The optional `v` (8 hex characters, the catalogue version) only makes the response immutable. **NATIVE: omit `v`.** No session is needed; do not send the token.

| Id | Request | Response `data` |
|---|---|---|
| CAT-1 | `GET /api/legends` | `LegendCard[]`, at most 60, in display order |
| CAT-2 | `GET /api/openings/{slug}` | `OpeningDetail`; 404 "That opening does not exist." |
| CAT-3 | `GET /api/openings?family&cursor&limit` or `?q` | `OpeningCard[]`, `meta {nextCursor, total?}` |
| CAT-4 | `GET /api/positions/{slug}` | `PositionDetail`; 404 "That position does not exist." |
| CAT-5 | `GET /api/positions?collection&theme&q&cursor&limit` | `PositionCard[]`, `meta {nextCursor, themes:[{key,count}], hint?}` |
| CAT-6 | `GET /api/openings/index?family=a..e` | `{rows: [slug, eco, name, ref][]}`; the only source of an opening's `ref` |

```ts
// CT/catalog.ts:47-68
LegendCard = {
  slug, ref,
  name,                      // ≤60 "Paul Morphy"
  initials,                  // ≤3  "PM"
  years,                     // "1837–1884" | "born 1963" | ""
  living: boolean,
  eraKey: "romantic" | "classical" | "soviet" | "modern" | null,
  style: string | null,      // ≤16 "Attack"
  portrait: { url96, url256, credit } | null,
  positionsCount, lessonsCount,
  playSlug: Slug | null,     // first playable position
}
// CT/catalog.ts:79-97
PositionCard = {
  slug, white, black,        // full names ≤80
  event: string | null, year: number | null,
  fen, sideToMove: "w"|"b", heroSide: "w"|"b",
  themes: string[],          // ≤8, "sacrifice", "attack", "endgame", or a Lichess theme key
  blurb: string | null,      // ≤280
  tc: { initialSeconds, incrementSeconds },
  label,                     // accessibility: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move."
  availableFrom: IsoDateTime | null,
}
// CT/catalog.ts:101-112
PositionDetail = PositionCard & {
  title: string | null,      // ≤80 "Kasparov vs Topalov"
  round: string | null,      // "Round 4"
  ecoCode: string | null, openingName: string | null,
  legendRefs: { white: {slug,name,living} | null, black: … | null },
  prefixSans: string,        // the moves that LED to the position, space separated
  startPly: number, hasExplanation: boolean,
}
// CT/catalog.ts:158-201
OpeningCard   = { slug, eco, name, line, placement /* FEN field 1 */, sideToMove }
OpeningDetail = {
  slug, eco, name, family: "a".."e", fen,
  plies: { san: string[], uci: string[], fens: string[] },  // fens[i] = the position after ply i+1
  ideas: (string | null)[],                                 // one per ply; "Book move." when there is no note
  userColor: "w" | "b", explanationUrl: string | null,
}
```

Behaviour that is easy to get wrong:

- CAT-3 with `q` returns the best matches (at most 48) with `nextCursor: null`. **`limit` is ignored when `q` is set** (seen live: `limit=3` returned 20 rows).
- CAT-3 without `q` is ordered by popularity; default and maximum page size 48; `meta.total` only on page 1.
- A cursor is bound to the catalogue version. After a content update: 400 `validation_failed`, `fields.cursor = "cursor_stale"`. Restart from page 1.
- CAT-5 `collection` is `legend-practice` (the practice set, in order), `featured`, or `legend:<slug>`. Default page 20, maximum 50. Items with a future `availableFrom` are left out and `meta.hint` says when they arrive.
- `PositionCard` has no title. The web builds one from the database: `title`, else `"{white} vs {black}"`, cut to 80 (`LRNP/_lib/catalogue.ts:54`). See N5.
- `GET /api/legends/{id}` is a legacy route that looks up by id or `ref`, answers in a different shape and returns 404 for a slug (`WEB/app/api/legends/[id]/route.ts`). Do not call it. `GET /api/legacy/pickers` (377 KB) is not for the apps either.

### 3.2 Member Learn endpoints

`auth: member`, `no-store`. 401 signed out, 402 `subscription_required` for non-members, 404 while `learn-v3` is off. Writes share one limit of 120 requests per 60 s per user (`CT/registry/learn.ts`).

**LRN-1 `GET /api/learn/progress?legend=<slug>` or `?scope=all`** (`CT/learn.ts:12-35`; exactly one parameter)

```ts
{ legends: [{ legendSlug, legendShort, done, total, nextSlug: Slug | null,
              lessons: [{ slug, status: "not_started"|"in_progress"|"completed", bestStars: 0..3 }] }] }
```

Lessons are in the legend's own order. `nextSlug` is the first one not completed. Unknown legend → 404. A legend without lessons → an empty entry.

**LRN-2 `POST /api/learn/lessons/{slug}/progress`** (body at most 8,192 bytes, `CT/learn.ts:37-84`)

```ts
{ runId: uuid, events: LessonEvent[] /* 1..20 */ }
LessonEvent =
  | { type:"start",      seq, resume: boolean, contentVersion: int }
  | { type:"checkpoint", seq, ply: 1..600, result: "first_try"|"after_wrong"|"hint"|"shown" }
  | { type:"position",   seq, ply: 0..600 }
  | { type:"complete",   seq, hints: 0..20, shown: 0..20, firstTry: 0..20, durationMs: 0..14_400_000 }
// seq 1..2000, increasing inside one run. Unknown keys are rejected.
→ { status, lastPly: int|null, stars: 1..3|null, bestStars: 0..3, attempts,
    milestone: "first_lesson"|null, next: { slug, title, legendShort }|null, planDone: int }
```

- `stars` and `next` are set only when this run is complete.
- Idempotent on `runId` + `seq`: re-sending a batch is safe.
- 409 `conflict`, `details {reason:"content_version_mismatch", contentVersion}` when the lesson was edited. 400 when a checkpoint ply is not one of the lesson's.
- Server rules (`WEB/lib/learn/progress.server.ts:142-213`): a new `runId` resets the answers and adds an attempt, unless `resume` is true, which keeps the answers up to the stored `lastPly`; only the first result of a checkpoint in a run counts; `complete` applies once per run and sets `lastPly` to null; `bestStars` never goes down.

**LRN-3 `POST /api/learn/openings/{slug}/drill`** (body at most 4,096 bytes, `CT/learn.ts:88-113`)

```ts
{ clientAttemptId: uuid, mistakes: 0..50, hintsUsed: 0..20, timeMs: 0..3_600_000, reviewedAt: IsoDateTime }
→ { card: { ref, due: IsoDateTime, dueLabel, created: boolean, rescheduled: boolean } }
```

- `reviewedAt` is clamped to between 7 days ago and 5 minutes ahead. Re-sending the same `clientAttemptId` returns the same card.
- 404 unknown opening. 409 `details.reason="drill_not_available"` for a line under 4 plies. 400 on `clientAttemptId` when the id was used before by someone else.
- Graded GOOD with no mistakes and no hints, else HARD. A card that is not due yet is not rescheduled.
- `dueLabel` is ready to print: "Now", "Today 14:35", "Tomorrow 08:00", "Fri 08:00", "Nov 6" (`TR/opening/due-label.ts:17-25`).

### 3.3 Related endpoints owned by other specs

- `GET /api/train/today` may include `lessons: [{legendSlug, legendShort, done, total, nextSlug}]` and `openingLines {due,total,nextDueLabel}` (rows built in `WEB/components/train/hub/learn-rows.ts`). The openings row starts a Train session of kind `openings`.
- `GET /api/review/{ref}/legend` and `GET /api/practice/context` belong to Review.
- Game create, checkpoint, complete: section 6 lists what is special for legend games.

---

## 4. Backend changes for native

### 4.1 Server-rendered pages with no JSON

| Web page | Loader | JSON today | Needed |
|---|---|---|---|
| `/legends/<slug>` | `getLegendPage` `LRNP/_lib/catalogue.ts:117` + `articlesForLegend` `WEB/lib/blog-related.ts` | none | **N1** |
| `/learn/legends` (path rows) | `getGuidePage` `LRNP/_lib/catalogue.ts:165` | none | **N2** |
| `/learn/lessons/<slug>` | `getLessonPayload` `WEB/lib/data/catalog/lessons.ts:138` + `getLessonProgress` `WEB/lib/data/learn.ts:50` | none | **N3** |
| `/learn/lessons/<slug>/complete` | the same two | derivable from the LRN-2 answer | none |
| `/legends/positions` | `getPositionsPage` `LRNP/_lib/catalogue.ts:47` | CAT-5, without titles | **N5** |
| `/legends/positions/<slug>` | `getPositionPage` `LRNP/_lib/catalogue.ts:67` | CAT-4, without the article link | N8 (optional) |
| `/openings/<slug>` | `getOpeningDetail` + `positionsVolume` + `explanationProse` `LRNP/openings/[slug]/page.tsx:52-122` | CAT-2, without ref, legends, prose | **N6** |
| `/learn/openings/drill/<slug>` | `getDrill` `WEB/lib/data/catalog/drill.ts:63` | derivable from CAT-2 | none (rule in 5.10) |
| `/learn/openings` | static prose + `getDrill("italian-game")` | prose is in the page file | none, bundle the prose (5.11) |
| `/play/legend/<slug>` | `findResumableLegendGame` `WEB/lib/games/legend.server.ts:350` | none | **N7** |

### 4.2 New and changed endpoints

New public endpoints go under `/api/catalog/…`. That prefix is free today, and it avoids `/api/legends/[id]`, whose dynamic segment has another name and other semantics.

**N1 (required). `GET /api/catalog/legends/{slug}`** — public, `public-static` (3,600 s + 86,400 s), tags `legends`, `lessons`, `positions`.

```ts
LegendDetail = {
  card: LegendCard,
  short: string,                 // ≤20 "Morphy" (last name token)
  birthPlace: string | null,
  bio: string | null,            // row.bio ?? row.shortDescription
  themes: string[],
  lessons:   { slug, title, sub, fen, orient: "w"|"b" }[],   // FamousGame
  positions: { position: PositionCard, title: string }[],    // PlayRow, "vs Anderssen, move 14"
  articles:  { slug, title }[],
}
```

404 `not_found` "That legend does not exist." for a hidden or unknown slug.
Files: schema in `CT/catalog.ts`; entry `legendDetail` in `CT/registry/catalog.ts`; handler `WEB/app/api/catalog/legends/[slug]/route.ts`, modelled on `WEB/app/api/openings/[slug]/route.ts`; move `getLegendPage` from `LRNP/_lib/catalogue.ts` to `WEB/lib/data/catalog/legend-page.ts` so that the page and the route share it.

**N2 (required). `GET /api/catalog/lessons`** — public, `public-static`, tags `lessons`, `legends`.

```ts
{ path: LessonBrief[] /* pathOrder, ≤5 */, lessons: LessonBrief[] /* all published, by legend then legendOrder */ }
LessonBrief = { slug, title, idea, legendSlug, legendName, legendShort, year, initials, minutes: 1..60 }
```

`minutes` = `round(durationSec/60)` limited to 1–60, as in `WEB/lib/learn/slots.server.ts`. Loader: `getGuidePage` plus `lessonsIndexVolume()` (`WEB/lib/data/catalog/volumes.ts`). Handler `WEB/app/api/catalog/lessons/route.ts`.

**For N1 and N2:** add `"/api/catalog(.*)"` to `noClerkApi` in `WEB/lib/auth/route-classes/p08.ts:42`, and add both ids to the lists in `CT/registry/registry.test.ts:83` and `:217`.

**N3 (required). `GET /api/learn/lessons/{slug}`** — `auth: member`, `no-store`, 404 for an unknown or unpublished lesson and while `learn-v3` is off.

```ts
{ lesson: LessonPayload /* CT/learn.ts:137, as it is */,
  progress: { status: "not_started"|"in_progress"|"completed", lastPly: int|null, contentVersion: int|null,
              bestStars, lastStars, attempts, checkpoints: Record<string /* ply */, CheckpointResult> } | null }
```

Files: a zod schema for `LessonPayload` (it is only a TypeScript type today) in `CT/learn.ts`; entry `lesson` in `CT/registry/learn.ts`; handler `WEB/app/api/learn/lessons/[slug]/route.ts` (new file next to the existing `progress/` folder) that follows `WEB/app/api/learn/progress/route.ts`: read the flag, then `getLessonPayload(slug)`, then `getLessonProgress(viewer, lessonId)`.

**N4 (required). LRN-2 accepts `from`.** The server reads `?from=` out of the `Referer` header (`WEB/app/api/learn/lessons/[slug]/progress/route.ts:29`, `lessonFromOf` in `progress.server.ts:230`). An app sends none, so `next` always follows the learning path instead of the legend's order. Add `from: z.enum(LESSON_FROM).optional()` to `LessonProgressBody` (`CT/learn.ts:63`) and use `ctx.body.from ?? lessonFromOf(…)`. `LESSON_FROM` = `legend, guide, train, plan, home, summary, bank, weakness` (`packages/analytics/src/events/learn.ts:15`).

**N5 (required). `title` on `PositionCard`.** Add `title: z.string().max(80)` in `CT/catalog.ts:79` and set it in `toPositionCard` (`WEB/lib/catalog/positions.ts:66`) to `(row.title?.trim() || `${row.white} vs ${row.black}`).slice(0,80)`. `PositionDetail` keeps its nullable `title`: override it in the `.extend`, or make both non-null.

**N6 (required for parity). More fields on `OpeningDetail`.** Add `ref: Ref`, `line: string` ("1.e4 e5 2.Nf3 Nc6 3.Bc4"), `legends: {slug, label, initials}[]` (at most 3) and `prose: string[]`. Move the rules now in `LRNP/openings/[slug]/page.tsx:52-65` and `:112-122` into `getOpeningDetail` (`WEB/lib/data/catalog/drill.ts:42`). Without `ref`, "Play This Opening" needs a CAT-6 download first.

**N7 (required). Resume of a legend game.** The web page looks up an unfinished `LEGEND_BOT` game on that position and redirects to it. `POST /api/games` with `reason:"new"` reuses an open game only when `plyCount < 2` (`WEB/lib/games/legend.server.ts:474-476`), so an app would start a second game while the first one is still open. Change that condition to reuse the open game at any ply count, for `reason` `new` and `next`. The response is already the full snapshot, so the app resumes from it. The web is unaffected, because its page has already looked for an open game before it posts. Add a case to `WEB/test/api/learn/legend-games.contract.int.test.ts:270`.

**N8 (optional). `articles: {slug,title}[]` on `PositionDetail`** from `POSITION_ARTICLES` (`WEB/lib/blog-related.ts:31`) for "Read the story".

---

## 5. Screens

Design tokens (`WEB/app/globals.css:276-483`), light / dark: background `#FAF9F6` / `#000`; surface `#FFF` / `#0A0A0A`; text `#1A1A1A` / `#FFF`; soft text 62 % black / 62 % white; border 8 % / 10 %; strong border 15 % / 20 %; accent `#3D3229` / `#FFF`; on accent `#FFF` / `#000`; fill `#F5F3F0` / `#161616`; good `#4F6B3A` / `#8FAE74`; bad `#A3412E` / `#E07B63`. Fonts: Instrument Serif (titles), Geist (text), Geist Mono (labels, clocks, moves). Corners are square; avatars are round. "Eyebrow" below = Geist Mono 11 px, medium, letter spacing 0.12 em, uppercase, soft text.

### 5.0 Navigation

Learn is a tab named "Learn" that opens Legends (`WEB/lib/nav/destinations.ts:219-226`). Under the top bar the web shows a 44 px, horizontally scrolling row with a 2 px accent underline on the current item (`WEB/components/marketing/LearnSubNav.tsx`): "Legends", "Openings", "Guide: learning from legends", "Guide: openings".

**NATIVE:** keep this row on the four root screens and add "Positions" after "Legends": on the web, legend positions are reached mainly from the Play hub. All other screens are pushed, with a system back.

```
Learn tab
 ├ Legends ── Legend detail ── Lesson player ── Lesson complete
 │              ├ Position detail ── Legend practice game
 │              └ Blog article (web view)
 ├ Positions ─ Position detail
 ├ Openings ── Opening detail ── Drill
 ├ Guide: learning from legends ── Lesson player
 └ Guide: openings (contains the Italian drill)
```

### 5.1 Legends catalogue (`/legends`)

Sources: `LRNP/legends/(catalogue)/page.tsx`, `loading.tsx`, `LRNP/legends/error.tsx`, `WEB/components/learn/LegendsBrowser.tsx`, `LegendCard.tsx`, `Portrait.tsx`, `SearchField.tsx`. Data: CAT-1 (the whole list in one call). Access: everyone.

**Layout, top to bottom.** Eyebrow "Learn · Chess legends"; serif h1 "Play through the games that shaped chess"; search field (48 px, "Search legends") with a "Filter" button; count "{n} legends" / "1 legend"; a single column of rows with 8 px gaps.

**Row** (min height 72): 44 px round avatar; serif 20 name; mono 12 `years · Era · style`, skipping what is empty ("1837–1884 · Romantic · Attack"); mono 12 counts ("12 positions · 5 lessons"; lessons are left out when 0; "0 positions" only when there are no lessons either). Helpers: `WEB/components/learn/legend-format.ts:21-37`.

**Avatar.** Portrait from `portrait.url96` / `url256` when present, with `credit` shown on the detail screen (licence condition). Otherwise a round disc with `initials`.

**Search** is local and instant. Fold accents and case; every word typed must be a prefix of some word of the name, splitting names on spaces, `-`, `'` and `.` (`WEB/lib/catalog/legends.ts:180-187`): "j pol" finds Judit Polgár.

**Filter sheet** "Filter legends", section "Era", single choice, only the eras present, in the order Romantic, Classical, Soviet, Modern. Button "Show {n} legends".

| State | Content |
|---|---|
| Loading | header and 8 skeleton rows |
| Empty catalogue | "No Legends Yet" / "The legends are being prepared. The legend positions are ready to play." / button "Legend Positions" |
| No match | "No legend matches “{q}”", or "No legend in this era yet" when only the filter is set / "We add legends with at least {min} annotated position(s). Try another name or clear the filter." / "Clear Search". **NATIVE:** `min` is not in the API; use "Try another name or clear the filter." |
| Error | "Failed to fetch the legends" / "The catalogue server didn't answer. Your connection looks fine." / "Try Again" + "Legend Positions" |

Visibility is decided on the server: a legend appears with at least `LEGEND_MIN_POSITIONS` positions (default **8 in production, 1 elsewhere**, `WEB/lib/catalog/legends.ts:45-54`) or at least one published lesson. Dev lists six legends, one of them (`veselin-topalov`) with 0 positions, 0 lessons and `playSlug: null`, so handle that row.

### 5.2 Legend detail (`/legends/<slug>`)

Sources: `LRNP/legends/[slug]/page.tsx:89-175`, `not-found.tsx`, `WEB/components/learn/LegendHero.tsx`, `LessonProgressIsland.tsx`, `legend-detail-view.ts`, `FamousGameCard.tsx`, `PositionRow.tsx`. Data: **N1**; members also LRN-1 `?legend=<slug>`.

**Layout.** Back to Legends. Hero: 72 px avatar (with the credit line under it when there is a portrait), serif h1 name, mono line `years · birthPlace · {Era} era · style`, bio paragraph (hidden when null). Actions. Tags "{n} positions", "{n} lessons", "Themes: a · b". Then the cards "Famous games", "Positions to play", "From the blog" (each card is hidden when empty, except Famous games).

**Actions**

| Button | Shown when | Label | Goes to |
|---|---|---|---|
| Primary | `card.playSlug` not null | member: "Play as {Short}", or **"Play This Position" when `card.living`**; out and none: "Start Your 7-day Free Trial to Play"; lapsed: "Renew · $5/month" | legend game on `playSlug`, `entry:"legend"` |
| Secondary | at least one lesson | "Lessons with {Short}", members also " · 2 of 5" | lesson player, slug `nextSlug ?? first lesson`, `from=legend` |

A living person must never be named in a call to action: this is a product rule (D8-18), not a style choice. While LRN-1 loads, keep a skeleton pill of the same width; on any failure drop the pill without a message (`LessonProgressIsland.tsx:55-64`). LRN-1 is cached for 5 minutes.

**Famous games** = published lessons. Row (min height 76): mini board at `fen` turned to `orient`, title, sub ("Morphy vs Duke of Brunswick & Count Isouard · Paris 1858"), arrow. Without lessons: "Lessons Coming Soon" / "Narrated lessons on {Short}'s games are being written. The positions below are ready to play." (second sentence only with positions).

**Positions to play.** Row: 56 px mini board turned to `heroSide`, title "vs Anderssen, move 14", line "White to move · 5+3", button "Play" (`entry:"legend"`). Tapping the rest of the row opens position detail.

**Not found:** "Legend not found" / "This link may be old, or the legend is not in the catalogue. The other legends are still there." / "Back to Legends".

### 5.3 Legend positions (`/legends/positions`)

Sources: `LRNP/legends/positions/(catalogue)/page.tsx`, `error.tsx`, `WEB/components/learn/PositionsBrowser.tsx`, `positions-view.ts`, `PositionRow.tsx`. Data: CAT-5 `?collection=legend-practice&limit=50` with N5.

**Layout (phone).** Selected position on top: full-width board turned to `heroSide`, line "Wijk aan Zee · 1999" and "White to move", card with title and a 2-line blurb. Then eyebrow "Featured positions", "{n} positions", "Filter". Then the list. Pinned at the bottom: primary CTA and "See Details".

**Row** (68 px): 56 px mini board, title, "Wijk aan Zee, 1999 · White to move", first theme as a tag. The selected row has the fill colour and a 2 px accent line on the left. Tapping a row selects it (it does not navigate); the first row is selected at start.

**CTA:** member "Play vs Bot" (`PositionsBrowser.tsx:222`; only position detail and legend detail change the label for a living hero); others per 2.1. `entry:"catalogue"`.

**Filter sheet** "Filter positions", section "Theme", multiple choice, a position matches if it has any chosen theme. Chips come from the loaded items, most common first (`positions-view.ts:19-23`). Theme label: split camel case, first letter upper ("kingsideAttack" → "Kingside attack"). Button "Show {n} positions".

| State | Content |
|---|---|
| No theme match | "No positions match these themes" / "Clear Filters" |
| Empty | "No positions yet" / "The legend positions are being prepared. Meet the legends in the meantime." / "Browse Legends" |
| Error | "Failed to fetch chess positions" / "The position server didn't answer. Your connection looks fine." / "Try Again"; the list reads "Nothing to show yet." |
| Offline | banner "You're offline. This page still works; playing and opening new pages need a connection." + "Retry"; the CTA is disabled and reads "Connect to Start a Game" |
| Arriving later | `meta.hint`, for example "Tal positions arrive in January" |

The practice set, in order, seen live on dev:

| # | Slug | Title | Clock | Hero side |
|---|---|---|---|---|
| 1 | `kasparov-topalov-1999` | Kasparov vs Topalov | 5+3 | w |
| 2 | `byrne-fischer-1956` | D. Byrne vs Fischer | 5+3 | b |
| 3 | `anderssen-kieseritzky-1851` | Anderssen vs Kieseritzky | 10+0 | w |
| 4 | `topalov-shirov-1998` | Topalov vs Shirov | 3+2 | b |
| 5 | `opera-game` | Morphy vs Brunswick & Isouard | 5+3 | w |

### 5.4 Position detail (`/legends/positions/<slug>`)

Sources: `LRNP/legends/positions/[slug]/page.tsx`, `not-found.tsx`, `WEB/components/learn/PositionPreview.tsx`; boards `V3iPhoneTryPosition` (390×844). Data: CAT-4.

**Layout.** 44–48 px bar: back ("Back to all positions"), centred label "Legend Position". Opponent bar (44 px): "Engine · as Topalov · Black" and "5:00". Full-width static board, hero side at the bottom. Own bar: "You · as Kasparov · White" and "5:00". Eyebrow "Wijk aan Zee · 1999 · Round 4". Serif 32 title. Tags: "White to move", "5+3 Blitz", "vs engine". Blurb (2 lines on the board design) followed by "You play White from here." Link "Read the story: {title}" (N8). "About This Game" opens the hero's legend page (hidden when `legendRefs[heroSide]` is null). Bottom: primary CTA (50 px), for members "Play vs Bot", or "Play This Position" when `legendRefs[heroSide].living` (`positions-view.ts:109`), others per 2.1; under it "Saved to your games and reviewed by the coach." `entry:"detail"`.

Speed class from `initialSeconds + 40 × incrementSeconds`: under 180 Bullet, under 480 Blitz, under 1,500 Rapid, else Classical (`LRNP/_lib/catalogue-view.ts:79-85`). "as {name}" is the last word of `white` or `black`.

**States.** Loading: skeleton lines of 11, 34, 22 and 40 px under a skeleton board. Not found: "Position not found" / "This link may be old, or the position was removed. The other legend positions are still there." / "Back to Positions". **NATIVE:** warm up the engine for members when this screen appears; the web starts loading it after 3 s idle.

### 5.5 Guide: learning from legends (`/learn/legends`)

Sources: `LRNP/learn/legends/page.tsx`, `LRNP/_lib/catalogue-view.ts:96-136`, `WEB/components/learn/GuideActions.tsx`. Data: CAT-1 (names per era) and **N2** (`path`).

1. Eyebrow "Guide · Learning from the legends"; h1 "How to learn from the games that shaped chess".
2. Three steps: `01` "Watch" "The coach narrates the game move by move." · `02` "Guess" "At the key moments the lesson stops and you find the move." · `03` "Play it out" "Continue from the legend's position against the engine."
3. "Four eras, four ideas", four stacked cards (period, era, names, idea). Names are the catalogue's legends of that era, or "No legends in the catalogue yet".

   | Era | Period | Idea |
   |---|---|---|
   | Romantic | 1850s | Attack first, count later |
   | Classical | 1920s | Simplify into won endgames |
   | Soviet | 1950s | Preparation and the initiative |
   | Modern | 1970s– | Precision and dynamic play |

4. Path card. Heading "Start with these five games" (number in words) / "Start with this game" / "Lessons are on their way". Body "Each one teaches one idea you can use in your next game. Play them in order." or, without lessons, "The first narrated lessons are being written. Until then, every legend's positions are ready to play." Rows: initials, "Morphy · The Opera Game, 1858", idea. Members open the lesson (`from=guide`); everyone else opens the legend page.
5. CTAs: "Start with the Opera Game" (first path lesson, hidden without one) and "Browse All Legends".

### 5.6 Lesson payload

`LessonPayload` (`CT/learn.ts:137-168`), delivered by N3, about 6 KB:

```ts
{ slug, title, idea, legend: { slug, short, name }, event, year, whiteName, blackName,
  legendColor: "w"|"b", orient: "w"|"b", startPly, endPly, startFen,
  steps: [{ ply, san, uci, fen /* after the ply */, narration: string|null,
            checkpoint: null | { prompt, hint, correctText, badge: "best"|"brilliant"|"great_find", alsoAccept: uci[] } }],
  intro, story, outro, durationSec, contentVersion,
  legendIndex: { order, total }, playItOut: { positionSlug, fromMove } | null }
```

Ply 1 is White's first move. `steps` covers `startPly+1 … endPly`. A move label is `"{(ply-1) div 2 + 1}{"." for White, "…" for Black}{san}"`: ply 31 → "16.Qb8+", ply 32 → "16…Nxb8" (`TR/lesson/sentence.ts:25-28`).

### 5.7 Lesson player (`/learn/lessons/<slug>?from=`)

Sources: `TR/lesson/machine.ts` (whole file), `TR/lesson/stars.ts`, `WEB/features/learn/lesson/*`; boards `V3iPhoneLesson` (393×852), `V3AndroidLesson` (412×915). Members only.

#### Phone layout

| Part | iPhone | Android |
|---|---|---|
| Top bar, 48 px | back 48×48; centred mono 11 uppercase "Opera Game · Challenge 1/3" (title without a leading "The "; at 400 px and below "Opera Game · 1/3"); Story button 44–48 | same |
| Meta row, 36 px | "Morphy · Paris 1858" left 13 px; "3 of 3 stars so far" right, mono | same |
| Board | min(358, height − 472) | min(380, height − 444) |
| Sheet | surface colour, top hairline, padding 12/16, gap 10 | same |
| Transport, 64 px (56 on short screens) | **replaces the tab bar** | same |

Sheet content: eyebrow "Challenge 1 / 3" and one 22×3 bar per checkpoint, gap 4 (done = accent, current = accent at 50 %, pending = 15 % black). Then the narrator: a 32 px dark round disc with the legend's initials, and the text at 15 px, line height 1.45. New text slides 3 px and fades in over 150 ms. While guessing: "Hint" and "Show Me Morphy's Move" (min height 44). When done: a green line "Lesson finished · 2 of 3 stars".

Transport grid 48/48/flex/48/56, gap 6: "Previous move", "Play Lesson" / "Pause" / "Resume", 4 px progress bar (`(pl − startPly)/(endPly − startPly)`, 200 ms), "Next move", speed "1×" → "1.5×" → "2×". When done, one full-width button "Finish Lesson" replaces it. The story opens as a bottom sheet titled "{title}: the story", serif italic 20 px, line height 1.35.

#### State machine

State: `runId`, `pl` (plies played), `phase` (`watch | guess | wrong | answered | done`), `playing`, `speed`, `hint`, `hinted[]`, `wrongs`, `wrong{uci,san,from,to}`, `answer{ply,via: move|also|shown}`, `results{ply → result}`, `completed`, `startedAt`, `seq`, `events[]`. The board shows the position after ply `pl`, or `startFen` at `startPly`.

| Action | Rule |
|---|---|
| start | `pl = startPly`; phase `guess` if the next ply is a checkpoint, else `watch`; paused; emit `start` |
| PLAY / PAUSE | only in `watch` or `answered` |
| tick (every 2,000 ms ÷ speed while playing) | advance |
| NEXT | only in `watch` or `answered`; stops playing, then advance |
| *advance* | at `endPly` → done. If the next ply is a checkpoint → `guess`, stop playing. Otherwise `pl + 1`, phase `watch`, emit `position`; if that reached `endPly` → done |
| PREV | `pl − 1`, never below `startPly`; phase `watch`, paused; clears hint, wrong and answer; emit `position` |
| MOVE | only while guessing, only `legendColor`, only legal moves. Expected `uci` → resolve(`move`). In `alsoAccept` → resolve(`also`): **the legend's move is played, not the member's**. Other legal move → `wrong`, `wrongs + 1`, the board stays at the checkpoint position, unlimited tries |
| HINT | once per checkpoint; adds the ply to `hinted` |
| SHOW | resolve(`shown`) |
| *resolve* | first time only: result = `shown` if shown, else `hint` if the hint was used, else `after_wrong` if there was a wrong try, else `first_try`; emit `checkpoint`. Then `pl` = the checkpoint ply, phase `answered`, **playing = true** (autoplay continues), emit `position`; at `endPly` → done |
| done | `pl = endPly`, paused; emit `complete` once per run |
| RESTART | a new `runId`, everything reset, speed kept |

- Stars = `max(1, 3 − hints − shown)`, where hints and shown count checkpoints. A wrong try costs nothing.
- Autoplay is anchored: tick *k* is due at `anchor + k × interval`. A timer more than one whole interval late starts a new anchor, so nothing races after the app returns from the background.
- `position` events stop at `seq` 1,950 (50 are reserved for checkpoints and the end). Drop an event equal to the last one.

#### Text (`machine.ts:484-505`)

| Situation | Text |
|---|---|
| at the start | `intro` |
| guessing | `checkpoint.prompt` |
| wrong | "Not Morphy's move: {san}. {hint}" |
| answered by the member | `correctText` |
| answered with an accepted alternative | "Also strong. Morphy played {san}. {correctText}" |
| shown | the ply's `narration`, else `correctText` |
| any other ply | `narration`, or empty |
| done | `outro` |

Possessive: a name ending in s takes only an apostrophe. On the board: wrong rings `#A3412E` on both squares, hint ring `rgba(3,105,161,0.9)` on the origin square of the expected move, last-move highlight, and a badge ("Best move", "Brilliant move", "Great find") on the target square of a resolved checkpoint. Accessibility: board label "Lesson board. After 16.Qb8+" / "Lesson board. Start position", bars "Challenge 1 of 3", speed "Narration speed 1×". Announce new text, except during autoplay in `watch`. With reduced motion, drop the text and star animations.

#### Resume

From N3 `progress`: resume when `contentVersion` matches **and** the status is `in_progress`, or it is `completed` with a non-null `lastPly` (an unfinished replay). Start at the prompt of the first checkpoint after `lastPly`, else at `lastPly`; outside `[startPly, endPly)` start from the beginning. Keep `results` up to `pl`. Send `start` with `resume: true` and a **new** `runId`.

Keep hints used on open checkpoints on the device per lesson (`{v: contentVersion, plies: []}`), restore them on resume and clear them on a fresh run. Otherwise leaving and returning turns "hint" into "first try".

#### Saving

- Queue nothing until the first PLAY, NEXT, PREV, MOVE, HINT or SHOW of a run: opening a lesson is not a start.
- Keep events in a durable queue per member. Send right after a checkpoint or the end, after 30 s idle, when the network returns, at launch and when the app goes to the background. At most 20 events a batch; inside a batch keep only the last `position`.
- "Finish Lesson" waits up to 3 s for the queue. If it fails, show the overlay "Lesson finished · saved on this device." / "We'll sync it when you're back online." and go on by itself once it is sent. **NATIVE:** the app has the payload and the results, so it can show the complete screen offline with local stars and fill in `next` and `milestone` later.
- 409 → toast "This lesson was updated. Reloading…", drop that run's events, reload N3. 402 → paywall, keep the queue. 404 → drop the events.
- After a successful send, update the cached LRN-1 and refresh Train today and Home.

### 5.8 Lesson complete

Sources: `WEB/app/(app)/learn/lessons/[slug]/complete/page.tsx`, `WEB/features/learn/lesson/LessonCompleteCard.tsx`, `StarRating.tsx`, `TR/lesson/sentence.ts:45-68`. Data: the LRN-2 answer, the payload and the local results.

**Layout (phone).** Final board first, 160–280 px, caption "17.Rd8# · 1–0", label "Final position: Rd8 is checkmate." Then eyebrow "Legend lesson · Morphy · 2 of 5"; three stars (44 px, 32 on short screens, amber 500, the rest faint, popping in 200 ms apart, label "2 of 3 stars"); serif h1 "Lesson complete"; the sentence; "Best: 3 stars" only when `bestStars > stars`; tag "Milestone · first legend lesson finished" when `milestone` is set; CTA; rows of 52 px.

**The sentence**, built from the results of this run:

```
"You found {firstTry} of {Morphy's} {n} moves on the first try"        ("move" when n = 1)
+ after wrong tries: " and {13.Rxd7 and 17.Rd8#} after a wrong try"    ("wrong tries" for more than one)
+ hints: 1 → " and used one hint on 16.Qb8+"; more → " and used 2 hints"   (a comma before "and" after the clause above)
+ shown: "; the coach showed you {list}"
+ "."  + " Wrong tries don't cost a star."                             (only with after_wrong results)
```

Lists read "a", "a and b", "a, b and c". Opening the screen later without results: "You finished the lesson with 2 of 3 stars."

| Action | Shown when | Goes to |
|---|---|---|
| "Next Lesson: {title}" (primary) | `next` not null | lesson `next.slug`, same `from` (default `legend`) |
| "You finished every Morphy lesson." (text) | `next` null | – |
| "Replay for 3 Stars" | under 3 stars | the player, a fresh run |
| "Play It Out from Move {fromMove} vs the Engine" | `playItOut` not null | legend game, `entry:"lesson"` |
| "Back to Legend Lessons" | always | legend detail |

Server rule for `next` (`WEB/lib/data/learn.ts:118-136`): with `from=legend`, the next lesson of that legend, null after the last; otherwise the next one on the learning path.

### 5.9 Openings catalogue (`/openings`, `/openings/eco/<letter>`)

Sources: `LRNP/openings/`, `WEB/components/learn/OpeningsSearch.tsx`, `OpeningsCatalogue.tsx`, `OpeningCard.tsx`, `FamilyChips.tsx`, `WEB/lib/catalog/eco.ts:7-13`. Data: CAT-3.

**Layout.** Eyebrow "Learn · Chess openings"; h1 "Openings, by family", or for a family "C · Open Games & French Defense" with "{name}: {description}." under it; search "Search openings"; chips "All", "A · Flank", "B · Semi-open", "C · Open", "D · Closed", "E · Indian"; count line; rows; "Load More"; the attribution line. **NATIVE:** infinite scroll instead of "Load More" is fine; keep the retry row.

**Row:** 56 px mini board from `placement` (White at the bottom), name, ECO tag, mono line `line`.

| Letter | Name | Description |
|---|---|---|
| A | Flank Openings | characterized by moves like 1.c4, 1.Nf3, or 1.f4, aiming to control the center indirectly |
| B | Semi-Open Games | where Black responds to 1.e4 with something other than 1...e5, including the Sicilian Defense, Caro-Kann, and Pirc |
| C | Open Games & French Defense | beginning with 1.e4 e5 or 1.e4 e6, including the Italian Game, Ruy Lopez, and French Defense |
| D | Closed & Semi-Closed Games | arising from 1.d4 d5, including the Queen's Gambit, Slav Defense, and related systems |
| E | Indian Defences | where Black responds to 1.d4 with 1...Nf6, including the Nimzo-Indian, Queen's Indian, and King's Indian |

**Search:** from 2 characters, after 200 ms without typing, normalised (trimmed, lower case, accents and move numbers removed, single spaces: "1. e4 e5 2.Nf3" → "e4 e5 nf3", at most 64 characters, `WEB/lib/catalog/openings.ts:55`); cancel older requests and keep the old rows while loading. The query may be an ECO code, moves or a name.

| State | Text |
|---|---|
| Browsing | "3,149 openings" (`meta.total`) |
| Searching | "Searching…" |
| Results | "{n} matches"; with 48 rows "Showing the 48 best matches. Refine your search." |
| No match | "No opening matches “{q}”" / "Try an ECO code like C50, a few moves like e4 e5 Nf3, or part of a name." / "Clear Search" |
| Search failed | "Couldn't search the openings. Try Again" (429: count down `retryAfterSec` first) |
| Next page failed | "Couldn't load more. Try Again" |
| Screen failed | "The Openings Didn't Load" / "Something went wrong on our side. Try again in a moment." / "Try Again" / "Browse the Legends" |
| First load | 10 skeleton rows |

Attribution, required on this screen (`OpeningsCatalogue.tsx:28`): "Opening names and lines from the Lichess chess-openings database (CC0). Opening popularity from the Lichess open database (CC0)."

### 5.10 Opening detail and drill

#### Opening detail (`/openings/<slug>`)

Sources: `LRNP/openings/[slug]/page.tsx`, `WEB/components/learn/OpeningStepper.tsx`, `opening-stepper-core.ts`. Data: CAT-2 with **N6**.

**Layout.** Board, White at the bottom (the web flips it with the F key; **NATIVE:** a flip button); "Move {pl} of {n}"; the idea of the current move; a strip of move chips ("3.Bc4", "3…Bc5"; tap to jump); transport "Start position", "Previous move", "Next move", "Last move", "Play the Line" / "Pause"; serif name; "C50 · Open game · 1.e4 e5 2.Nf3 …"; "Legends who played it"; "About the {name}" with the `prose` paragraphs; CTAs.

- Starts at ply 0, where the idea is "{family name}: {family description}." A null idea shows nothing.
- "Play the Line" moves every 900 ms and restarts from 0 at the end.
- "Legends who played it": at most 3 chips ("Morphy vs Karl, 1858" with initials) → legend detail.
- CTAs: members "Play This Opening" (bot setup with this opening's `ref`; the web uses `/play?opening=<ref>`); everyone "Drill the Line" when there are at least 4 plies.
- Family label in the line: A "Flank opening", B "Semi-open game", C "Open game", D "Closed game", E "Indian defence".
- Not found: "We Couldn't Find That Opening" / "It may have moved. Search the catalogue by name, ECO code or moves." / "Browse Openings".

#### Drill (`/learn/openings/drill/<slug>`)

Sources: `WEB/components/learn/LineDrill.tsx`, `line-drill-core.ts`, `TR/opening/accept.ts`, `WEB/features/learn/drill/*`. Everyone may drill; only a member's result is saved.

Build the script from CAT-2: `plies`, `ideas`, `userColor` as they are; `startFen` = the normal start position; `intro` = "{family name}: {family description}."

**Rules** (`line-drill-core.ts:100-141`): the board faces `userColor`. The other side replies by itself after 400 ms, and starts when `userColor` is b. A user move is right when its UCI is the expected one, or when the resulting position has the same first four FEN fields as the expected one (a transposition). Any other legal move is wrong: `mistakes + 1`, shown for 600 ms with the squares tinted `rgba(210,120,110,0.45)` (from) and `0.55` (to), then slid back. The message "{san} is a fine move, but it isn't the {short}. {idea}" stays until the next action. "Show the Move" draws an arrow `#0369A1` and counts once per ply. "Restart" starts over.

`{short}` = the name before ":" without a final Game, Opening, Defense or Defence. Time runs from when the board is ready to the last move; limit `timeMs` to 3,600,000.

**Layout.** Bar "Black · replies automatically"; board; bar "You · White" and "Move {pl} of {n}"; eyebrow "Openings · C50 · Drill"; heading "Drill the Italian"; "Play White's moves from memory. Black replies by itself. A wrong move slides back."; idea of the last move (the intro at the start); progress "2 of 5 White moves"; "Show the Move" and "Restart"; "New to this line? Step through the {name} first." → opening detail.

**When the line is complete**

| Who / result | Text | Actions |
|---|---|---|
| out, none | "Line complete. Start your free trial to get this line back tomorrow." | trial CTA, "Again" |
| lapsed | "Line complete. Renew your membership to get this line back tomorrow." | renew CTA, "Again" |
| member, saving | "Line complete." | "Saving…", "Again" |
| member, saved | "Line complete. In your review queue · {dueLabel}." | "Study the Ideas", "Again" |
| member, failed | "Line complete. We couldn't save it to your queue." | "Retry", "Again" |
| member, offline | "Line complete. Saved on this device. It goes to your review queue when you're back online." | "Study the Ideas", "Again" |
| 401 / 402 from the server | as "out, none" | trial CTA, "Again" |
| `learn-v3` off (404), or under 4 plies | "Line complete." | "Study the Ideas", "Again" |

"Study the Ideas" opens opening detail. "Again" is a new run with a new `clientAttemptId`. Keep unsent results in a durable queue keyed by `clientAttemptId`; request timeout 10 s; 400, 404 and 409 drop the entry; 401 and 402 stop the queue; a network error keeps it.

### 5.11 Guide: openings (`/learn/openings`)

Source: `LRNP/learn/openings/page.tsx:73-148`. A static article around the drill of `italian-game`: eyebrow "Guide · Openings · Part 2", heading "Drill the Italian", button "In This Guide" that opens a sheet with the numbered parts:

1. "Why openings matter less than you think"
2. "Drill: the Italian Game"
3. "Three principles: centre, development, king safety"
4. "When to leave theory"

**NATIVE:** bundle the prose of parts 1, 3 and 4 as a localised text file, copied word for word from lines 73-132 of that page. It has two links: "Morphy–Anderssen King's Gambit" → `/blog/morphy-anderssen-kings-gambit-rook-invasion`, and "Browse the openings catalogue" → the Openings screen. It ends "Written by Rohit Pandit". The drill gets its line and ideas from CAT-2 (`italian-game` has 10 plies with a note on each).

---

## 6. Legend practice game

A bot game from a legend's position: `/play/legend/<slug>?entry=&color=`. It runs on the ordinary local bot game (engine on the device, checkpoint and complete endpoints; see the Play and engine specs). This section lists only what differs. Sources: `WEB/app/(app)/play/legend/[slug]/page.tsx`, `WEB/features/legend-practice/*`, `WEB/lib/games/legend.server.ts`, `CT/games.ts:55-166`; boards `V3iPhoneTryGame` (393×852), `V3AndroidTryGame`. Members only.

### 6.1 Starting

Show at once: the position's board, eyebrow "Legend practice", title, "Wijk aan Zee · 1999 · White to move", "Starting the game…". Then:

```http
POST /api/games
Idempotency-Key: <uuid, new for each press>

{ "mode":"LEGEND_BOT", "start":{"kind":"legend_position","slug":"kasparov-topalov-1999"},
  "reason":"new", "entry":"catalogue", "color":"w" }
→ 201 { "data": { "game": GameSnapshot } }
```

- `entry`: `catalogue` (default), `detail`, `legend`, `next`, `home`, `onboarding`, `lesson`, `playhub` (`CT/games.ts:63`). It decides the back target and which positions "Next Position" cycles through.
- `reason`: `new`; `next` together with `entry:"next"`; `rematch` or `restart` with `parentGameRef`.
- Leave `color` out to play the hero's side. A rematch swaps colours; a restart keeps them.
- The clock comes from the position; `tc` is not used for a new game. Level: `botElo` 400–2200 in steps of 100, by default from the member's rating. Always unrated.
- 30 s of study for `reason:"new"` with any entry except `next`; none for next, rematch and restart.

| Error | UI |
|---|---|
| 404 | "This position isn't available any more" / "All Positions" |
| 409 `in_flight` | retry once by itself after `retryAfterSec` (default 2 s) |
| 429 | count down, then allow a retry |
| Timeout | "Starting is taking longer than usual." + "Try Again" |
| Other | "The game didn't start." + " Request {requestId}." + "Try Again" |
| 402 | paywall |
| 400 `mode_not_available` | `learn-v3` is off: go back, hide Play |

### 6.2 Snapshot additions

```ts
GameSnapshot.legend = {            // present only for legend games; the wire `mode` is still "BOT"
  slug, heroName, opponentName,    // "Kasparov", "Topalov"
  heroSide: "w"|"b", heroLiving: boolean,
  legend: { slug, short } | null,
  seriesNo: number,                // 1, 2, 3 … through rematches and restarts
  entry, next: { slug, title } | null,
  reveal?: LegendCompleteExtra,    // only once the game is finished
}
GameSnapshot.study    = { endsAt /* epoch ms, server clock */, ready: { w: boolean, b: boolean } } | null
GameSnapshot.position = { name, event, year, afterLabel /* "after 23…Qd6" */, legendSide }
```

"as {name}" in the player bars: the member is the hero when their colour equals `heroSide`, else the opponent (`WEB/features/legend-practice/plays-as.ts`).

### 6.3 Study phase

Moves are locked, the board can be looked at, the engine waits. Card: 52 px countdown ring and time (red and larger from 5 s), "Study the position", position name, "Wijk aan Zee · 1999 · after 23…Qd6", "You play Kasparov · White to move. Moves are locked: plan your first move.", button "I'm Ready". It ends with the button or at `study.endsAt`.

### 6.4 During the game

- **Top bar.** Two lines, "Kasparov vs Topalov" and "5+3 · practice · game 2". A name over 20 characters becomes "Morphy" and "vs Brunswick & Isouard · 5+3 · game 2", never cut in a word (`LegendGameHeader.tsx:81-95`). Back → legend detail when `entry` is `legend`, else position detail.
- **Coach line** before the first move: "You play {hero} from here. Clocks start once both sides have moved; Rematch swaps colours." On the other side: "You play against {hero} this time: the engine plays {hero}'s side and moves first. Rematch swaps colours."
- **Clocks** start once both sides have moved.
- **Assists are off at the start.** A toggle (label "Turn on assists: Hint and Takeback" / "Assists on: Hint and Takeback") reveals "Hint" and "Undo". A game that already used one keeps them on after a reload.
- **"Restart"** asks once the member has made 2 moves: sheet "Restart from the position?" / "This game is discarded." / "Keep Playing" / "Restart".
- **More:** Offer draw, Resign, Flip board.
- **Background.** Both clocks pause while the app is hidden, and the member is told on return. The web says "Paused while this tab was hidden". **NATIVE:** "Paused while the app was in the background".
- **Layout of the board design:** 44 px top bar, player bars, full-width board, status line, coach note, move list (grid 34 / 1 / 1, 30 px rows, mono 13), action bar.

### 6.5 Saving

As any bot game: `POST /api/games/{ref}/checkpoint` during play and `/complete` at the end, tried again after 1, 4 and 15 s. 422 → "This game couldn't be saved."

### 6.6 Result

`complete` returns `legend`:

```ts
{ foundLegendMove: boolean|null, legendMoveSan: "24.Rxd4"|null, userFirstSan: "24.Qc1"|null,
  legendMateMove: int|null, teaserKey: "found"|"different"|"other_side"|"graded",
  next: { slug, title } | null }
```

Result sheet from the bottom (grab handle, 240 ms): serif 28 title; the "Coach review" teaser; actions.

| Case (in this order) | Teaser headline |
|---|---|
| offline, no answer yet | "Saved offline · the coach will review it when you're back online" |
| the member made no move, legend's move known, not `other_side` | "You didn't play a move. Kasparov played 24.Rxd4 here." |
| the member made no move, otherwise | "You didn't play a move this time." |
| `graded`, game under 6 plies | "The game ended before the coach had anything to grade." |
| `found` | "You found 24.Rxd4, the move Kasparov played." |
| `different` | "You played 24.Qc1. Kasparov played 24.Rxd4 here." |
| `other_side` | "You played the other side this time." |
| `graded` | "The coach has graded every move of this game." |

Body: under 6 plies "Too short to review. Play a few more moves and the coach grades every one of them."; else "The full review grades all {n} of your moves, marks the key moments and shows what to play instead." (n = the member's moves; "your move" for 1, "the game" for 0). Source `WEB/features/legend-practice/teaser-copy.ts`. When the member mates on move `legendMateMove`: "Checkmate · move 17, just like Morphy".

| Action | Effect |
|---|---|
| "Rematch · as Black" | `reason:"rematch"`; toast "Rematch: colours swapped. You play Black." |
| "Restart" | `reason:"restart"` |
| "Next Position" | `next.slug`, `reason:"next"`, `entry:"next"`; hidden without `next`. After the fifth position it starts again at the first; from a legend page it stays with that legend |
| "All Positions", or "Back to Morphy" when `entry` is `legend` | positions list / legend detail |
| "Share" | link `https://www.playchess.tech/legends/positions/{slug}` (critic: `www`, the apex redirects); PGN from `GET /api/games/{ref}/pgn` |
| "Coach review" | the review of this game (see the Review spec) |

An aborted game offers only Rematch and Restart.

---

## 7. Search

Sources: `CT/search.ts`, `WEB/lib/data/search.ts`, `WEB/lib/search/*`, `WEB/components/system/NotFoundSearch.tsx`, `WEB/lib/api/queries/search.ts`.

```
GET /api/search?q&types&limit       public; CDN 300 s
GET /api/me/search?q&types&limit    any signed-in user; 60 requests per 60 s; adds the user's games
→ { results: [{ type, ref, title, subtitle, href, fen? }] }     // at most 30
type = page | help | legend | position | opening | game
```

`q` 2–64 characters (send it trimmed, lower case, single spaces); `types` a comma list; `limit` per type, default 4, maximum 10. `types=game` on the public path → 400.

**Route by `type` and `ref`. Never parse `href` for catalogue rows:** it holds the old addresses (`/legends/<cuid>`, `/position/<cuid>`), built in `WEB/lib/data/p11-catalog-source.server.ts:161-165`.

| `type` | `ref` | Opens |
|---|---|---|
| `legend` | slug | legend detail |
| `position` | slug | position detail; show the mini board from `fen` |
| `opening` | slug | opening detail |
| `game` | game ref | the review |
| `page` | id: `home, play, how, bank, legends, games, pricing, help, blog` | the native screen for that id |
| `help` | id | help article (web view) |

On the web, search is a field on the 404 page and the command palette; there is no search screen. **NATIVE:** a search button on the Learn root (and Home if that spec wants it) with one field, placeholder "Positions, legends, pages". Below 2 characters show "Popular pages"; then "Search results" in the server's order. Wait 150 ms after typing, cancel older requests, time out after 8 s, remember the last 20 answers. No result: "Nothing matches “{q}”. The help center has guides for every page." Subtitles come ready from the server ("Legend · 1837–1884", "C50 · 1.e4 …", "Won · 12 Nov 2026"). Position titles here are the full player names, not the short title.

---

## 8. Assets and licences

| Asset | Where | Licence | Action for the apps |
|---|---|---|---|
| Legend portraits | media host in `NEXT_PUBLIC_MEDIA_URL`, `…-96.webp` and `…-256.webp` | recorded per image; the credit must be shown | none exist; build the initials disc and support a portrait with credit |
| Opening explanation JSON | same media host (`explanationUrl`) | own content | use N6 `prose`; do not download it in the app |
| Opening names, lines, popularity | API | Lichess, CC0 | show the attribution of 5.9 and list it on the licences screen |
| Lesson and guide text | API / bundled | own content | none |
| Move badges (best, brilliant, great find) | `WEB/public/board_icons` | made by the owner | bundle these SVGs as vector assets (critic: `ARCHITECTURE.md` R20) |
| Piece images | `WEB/public/chess-icons/*.png` | **unknown**: "replaced or documented before launch" (`WEB/content/legal/licenses.ts`) | (critic) the owner decided on 2026-12-25 to use these images: take the masters from `packages/native-design/pieces` (`ARCHITECTURE.md` R17) and record their origin in `licenses.ts` |
| Sounds | `WEB/public/sounds/*.webm` | **unknown**, same file | **do not ship**; use `packages/native-design/sounds` (critic: `ARCHITECTURE.md` R13) |
| Fonts Geist, Geist Mono, Instrument Serif | Google Fonts | SIL OFL | may be bundled, include the licence text |

Mini boards are drawn from FEN on the device; there are no board images. Article board squares: light `#E9E2D4`, dark `#8F7865` (`WEB/components/learn/og/board-svg.ts:33-34`).

---

## 9. Offline, cache and deep links

**Cache.** Keep CAT and N1/N2 answers on disk; show them at once and refresh when older than 1 hour. LRN-1: 5 minutes. N3: always refresh when online and keep the last copy so that a lesson can be opened offline; the server checks `contentVersion` when it syncs.

**Works offline with cached data:** catalogue, legend and opening details, drills, lessons that were opened before. **Needs a connection:** starting a legend game, search, first opening of a detail.

**Durable queues:** lesson events (per lesson and run) and drill results, per member. Never send one account's queue with another account's session.

**Deep links** (one address for web and app):

| Address | Screen |
|---|---|
| `/legends`, `/legends/<slug>` | 5.1, 5.2 |
| `/legends/positions`, `/legends/positions/<slug>` | 5.3, 5.4 |
| `/openings`, `/openings/eco/<a-e>`, `/openings/<slug>` | 5.9, 5.10 |
| `/learn/legends`, `/learn/openings`, `/learn/openings/drill/<slug>` | 5.5, 5.11, 5.10 |
| `/learn/lessons/<slug>` | 5.7; `/complete` opens the player when there is no finished run |
| `/play/legend/<slug>` | 6 |
| `/legends/<cuid>`, `/openings/<cuid>`, `/position/<cuid>`, `/try`, `/try/<…>` | old links. Map a legend by `LegendCard.ref` and an opening through CAT-6. A position cannot be mapped (cards have no `ref`): open it in the browser |

---

## 10. Telemetry

Event names used on the web, to keep the funnels in one place: `legend_catalogue_viewed`, `legends_searched`, `legends_filtered`, `legend_viewed`, `legend_position_selected`, `legend_cta_clicked`, `learn_paywall_hit {surface, visitor}`, `guide_viewed`, `guide_cta_clicked`, `openings_searched`, `openings_family_selected`, `opening_viewed`, `opening_line_played`, `opening_drill_started`, `opening_drill_completed`, `learn_lesson_story_toggled`, `learn_lesson_speed_changed`, `learn_lesson_complete_viewed`, `learn_lesson_next_clicked`, `learn_lesson_replay_clicked`, `learn_lesson_play_it_out_clicked`.

Sent by the server, so do not send them from the app: `learn_lesson_started`, `learn_lesson_checkpoint`, `learn_lesson_completed`, `opening_card_saved`, `legend_practice_started`, `legend_practice_completed`, `legend_practice_aborted`. Property lists: `packages/analytics/src/events/learn.ts`. Never send a FEN, a move or the text of a search.

---

## 11. Open points

**For the owner**

1. Lessons: one is written and none is published on dev. Decide how many must exist at store launch, or hide the lesson entry points until then.
2. `LEGEND_MIN_POSITIONS`: with the production default of 8, a legend with fewer positions and no lesson is hidden. On dev no legend has more than 1 position and none has a lesson, so with the same data the production catalogue would be empty. Production data was not checked.
3. `learn-v3` must be on for the members who use the apps.
4. Pieces and sounds need a licence or a replacement before a store build.
5. Trial and price labels depend on the in-app purchase decision.
6. Portraits, and the use of living players' names, need a decision before store screenshots are made.

**Risks for the builders**

- Porting the lesson machine by feel. Port the unit tests next to `TR/lesson/machine.ts`, `sentence.ts` and `TR/opening/accept.ts` first.
- Building legend games before N7: members collect duplicate open games.
- Treating 404 from a member endpoint as "missing content": with `learn-v3` off, everything is a 404.
- Showing `legendMoveSan` before the game is finished, or logging it.
