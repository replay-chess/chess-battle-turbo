// The public Learn catalogue (phase-08 plan §7.1, §7.2, §7.4): legends, legend positions, openings, lesson cards, the
// admin position verify (ADM-5), the admin legend list (ADM-6 GET) and the internal revalidation (INT-R).
// Registry entries: registry/catalog.ts. Handlers: WEB/app/api/{legends,openings,positions,admin,internal}/**.
//
// SPOILER RULE (plan §11): no DTO in this file has `legendMoveUci`, `legendMoveSan`, `legendMateMove` or `pgn`. The
// move a legend played from a practice position exists only in the server-only loader `getPositionForPlay()`
// (WEB/lib/data/catalog/positions-play.ts) and is revealed by PLAY-4 after the game ends. catalog.test.ts asserts the
// keys are absent from every public DTO, parsed from loader output.
//
// Server and test use only (zod). Client code imports the TYPES (`import type`), and passes the schema to api()
// only as `process.env.NODE_ENV === "production" ? undefined : X` (no zod in production chunks, IC §3).
import { z } from "zod";
import { Color, CursorParam, IsoDateTime, Limit, Ref, Slug } from "./common";

export { Slug };

/** `getCatalogVersion()`: sha1 of the volumes' own hashes, first 8 hex characters (plan §8.10). */
export const CatalogVersion = z.string().regex(/^[0-9a-f]{8}$/);
export type CatalogVersion = z.infer<typeof CatalogVersion>;

export const ERA_KEYS = ["romantic", "classical", "soviet", "modern"] as const;
export const EraKey = z.enum(ERA_KEYS);
export type EraKey = z.infer<typeof EraKey>;

/** ECO family letters, lower-case on the wire and in URLs (`/openings/eco/c`). */
export const LETTERS = ["a", "b", "c", "d", "e"] as const;
export const Letter = z.enum(LETTERS);
export type Letter = z.infer<typeof Letter>;

/** An open set: `sacrifice | attack | endgame` plus Lichess theme keys. */
export const PositionTheme = z.string().regex(/^[a-z][a-zA-Z]{2,30}$/);
export type PositionTheme = z.infer<typeof PositionTheme>;

/** An ECO code as stored (`C50`). */
export const EcoCode = z.string().regex(/^[A-E]\d{2}$/);
export type EcoCode = z.infer<typeof EcoCode>;

/** A position's default clock (plan §8.5: KT, BF, Opera 5+3; AK 10+0; TS 3+2). */
export const PositionTc = z.object({
  initialSeconds: z.number().int().min(15).max(10_800),
  incrementSeconds: z.number().int().min(0).max(180),
});
export type PositionTc = z.infer<typeof PositionTc>;

// ── CAT-1 `GET /api/legends` ─────────────────────────────────────────────────────────────────────────────────────

export const LegendCard = z.object({
  slug: Slug,
  /**
   * `legends.referenceId`. [P8 stage A] Not in the plan's §7.1 card: the legacy `/play` legend picker (kept until
   * P9's Play hub, IC §4.1) and the e2e fixtures start a game with `{kind: "legend", legendRef}`, so CAT-1 carries it.
   * A cuid is already public (the legacy `/legends/<cuid>` URLs).
   */
  ref: Ref,
  name: z.string().max(60),
  initials: z.string().max(3),
  /** "1837–1884" | "born 1963" | "". */
  years: z.string().max(16),
  /** D8-18: a living legend reads "Play This Position", never "Play as …". */
  living: z.boolean(),
  eraKey: EraKey.nullable(),
  style: z.string().max(16).nullable(),
  portrait: z.object({ url96: z.string().url(), url256: z.string().url(), credit: z.string().max(160) }).nullable(),
  positionsCount: z.number().int().nonnegative(),
  lessonsCount: z.number().int().nonnegative(),
  /** The first playable position (S6 "Play as …", P9 hub). */
  playSlug: Slug.nullable(),
});
export type LegendCard = z.infer<typeof LegendCard>;

export const LegendsQuery = z.strictObject({ v: CatalogVersion.optional() });
export type LegendsQuery = z.infer<typeof LegendsQuery>;

export const LegendsData = z.array(LegendCard).max(60);
export type LegendsData = z.infer<typeof LegendsData>;

// ── CAT-4 / CAT-5 positions ──────────────────────────────────────────────────────────────────────────────────────

export const PositionCard = z.object({
  slug: Slug,
  /** The row's heading: the position's own title ("Kasparov vs Topalov"), else "{white} vs {black}" (native N5). */
  title: z.string().max(80),
  white: z.string().max(80),
  black: z.string().max(80),
  event: z.string().max(120).nullable(),
  year: z.number().int().nullable(),
  fen: z.string().max(100),
  sideToMove: Color,
  heroSide: Color,
  themes: z.array(PositionTheme).max(8),
  blurb: z.string().max(280).nullable(),
  tc: PositionTc,
  /** a11y: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move." */
  label: z.string().max(160),
  /** A future instant: the static pages render it as `upcoming`; servers exclude it at `ctx.now` (D8-17). */
  availableFrom: IsoDateTime.nullable(),
});
export type PositionCard = z.infer<typeof PositionCard>;

export const PositionLegendRef = z.object({ slug: Slug, name: z.string().max(60), living: z.boolean() });
export type PositionLegendRef = z.infer<typeof PositionLegendRef>;

/** A blog article about a legend or a position (`/blog/<slug>`), as the web pages link it (WEB/lib/blog-related.ts). */
export const CatalogArticle = z.object({ slug: Slug, title: z.string().max(160) });
export type CatalogArticle = z.infer<typeof CatalogArticle>;

export const PositionDetail = PositionCard.extend({
  /** The position's own title or null (the page then writes its short-name heading); the card's `title` never is. */
  title: z.string().max(80).nullable(),
  round: z.string().max(24).nullable(),
  ecoCode: EcoCode.nullable(),
  openingName: z.string().max(80).nullable(),
  legendRefs: z.object({ white: PositionLegendRef.nullable(), black: PositionLegendRef.nullable() }),
  /** AP-16: one space-separated SAN string of plies 1..startPly, not an array. */
  prefixSans: z.string().max(2400),
  startPly: z.number().int().min(0),
  hasExplanation: z.boolean(),
  /** "Read the story" (native N8). */
  articles: z.array(CatalogArticle).max(10),
});
export type PositionDetail = z.infer<typeof PositionDetail>;

/** The keys that must never appear in a public position DTO, a volume or a game snapshot (plan §11). */
export const SPOILER_KEYS = ["legendMoveUci", "legendMoveSan", "legendMateMove", "pgn"] as const;

export const POSITION_COLLECTIONS = ["legend-practice", "featured"] as const;
/** `legend-practice` | `featured` | `legend:<slug>` (D8-2: the collections are virtual). */
export const PositionCollection = z.union([
  z.enum(POSITION_COLLECTIONS),
  z.string().regex(/^legend:[a-z0-9]+(?:-[a-z0-9]+)*$/).max(87),
]);
export type PositionCollection = z.infer<typeof PositionCollection>;

/** Search text: trimmed, 2–64 characters. `%` and `_` are plain characters (the search is in memory, D8-6). */
export const CatalogQueryText = z.string().trim().min(2).max(64);

export const PositionsQuery = z.strictObject({
  collection: PositionCollection,
  theme: PositionTheme.optional(),
  q: CatalogQueryText.optional(),
  cursor: CursorParam,
  limit: Limit(20, 50),
  v: CatalogVersion.optional(),
});
export type PositionsQuery = z.infer<typeof PositionsQuery>;

export const PositionsData = z.array(PositionCard).max(50);
export type PositionsData = z.infer<typeof PositionsData>;

/** CAT-5 `meta` (route() adds `nextCursor`). */
export const PositionsMeta = z.object({
  nextCursor: z.string().nullable(),
  themes: z.array(z.object({ key: PositionTheme, count: z.number().int().nonnegative() })),
  /** "{Legend} positions arrive in {Month}" when a not-yet-available item exists (plan §8.3). */
  hint: z.string().max(120).optional(),
});
export type PositionsMeta = z.infer<typeof PositionsMeta>;

export const SlugParams = z.object({ slug: Slug });
export type SlugParams = z.infer<typeof SlugParams>;

export const VersionQuery = z.strictObject({ v: CatalogVersion.optional() });
export type VersionQuery = z.infer<typeof VersionQuery>;

// ── CAT-2 / CAT-3 / CAT-6 openings ───────────────────────────────────────────────────────────────────────────────

export const OpeningCard = z.object({
  slug: Slug,
  eco: EcoCode,
  name: z.string().max(120),
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4" (the first 8 plies). */
  line: z.string().max(80),
  /** FEN field 1 of the line's final position, for the client MiniBoard. */
  placement: z.string().max(72),
  sideToMove: Color,
});
export type OpeningCard = z.infer<typeof OpeningCard>;

export const OpeningsQuery = z.strictObject({
  q: CatalogQueryText.optional(),
  family: Letter.optional(),
  cursor: CursorParam,
  limit: Limit(48, 48),
  v: CatalogVersion.optional(),
});
export type OpeningsQuery = z.infer<typeof OpeningsQuery>;

export const OpeningsData = z.array(OpeningCard).max(48);
export type OpeningsData = z.infer<typeof OpeningsData>;

/** CAT-3 `meta`: `total` only without `q` and on page 1. */
export const OpeningsMeta = z.object({ nextCursor: z.string().nullable(), total: z.number().int().nonnegative().optional() });
export type OpeningsMeta = z.infer<typeof OpeningsMeta>;

/** "Legends who played it": `slug` is the hero's `/legends/<slug>`, `label` "Kasparov vs Topalov, 1999". */
export const OpeningLegend = z.object({ slug: Slug, label: z.string().max(180), initials: z.string().max(3) });
export type OpeningLegend = z.infer<typeof OpeningLegend>;

export const OpeningDetail = z.object({
  slug: Slug,
  /** `openings.referenceId`: "Play This Opening" starts a game with `{kind: "opening", openingRef}` (native N6). */
  ref: Ref,
  eco: EcoCode,
  name: z.string().max(200),
  family: Letter,
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4", as on the card. */
  line: z.string().max(80),
  /** The final position of the opening's own line (`pgn`). */
  fen: z.string().max(100),
  /** The teaching line (`drillLine ?? pgn`), computed with chess.js inside the cached loader. */
  plies: z.object({ san: z.array(z.string().max(10)), uci: z.array(z.string().max(5)), fens: z.array(z.string().max(100)) }),
  /** `moveNotes[i] ?? (i < pgnPlies ? "Book move." : null)` (plan §8.8). */
  ideas: z.array(z.string().max(200).nullable()),
  /** The side that played the last ply of `pgn` (plan §8.8). */
  userColor: Color,
  explanationUrl: z.string().url().nullable(),
  /** Verified legend positions with this ECO code. */
  legends: z.array(OpeningLegend).max(3),
  /** The authored explanation as plain paragraphs; empty without one. */
  prose: z.array(z.string().max(4000)).max(400),
});
export type OpeningDetail = z.infer<typeof OpeningDetail>;

export const OpeningIndexQuery = z.strictObject({ family: Letter, v: CatalogVersion.optional() });
export type OpeningIndexQuery = z.infer<typeof OpeningIndexQuery>;

/**
 * `[slug, eco, name, ref]`. [P8 stage A] The plan's tuple is `[slug, eco, name]`; the 4th element is the opening's
 * `referenceId`, because the two callers the plan moves onto CAT-6 send it on: the admin tournament form
 * (`openingReferenceId`) and the legacy `/play` opening picker (`{kind: "opening", openingRef}`).
 */
export const OpeningIndexRow = z.tuple([Slug, EcoCode, z.string().max(200), Ref]);
export type OpeningIndexRow = z.infer<typeof OpeningIndexRow>;

export const OpeningIndexData = z.object({ rows: z.array(OpeningIndexRow) });
export type OpeningIndexData = z.infer<typeof OpeningIndexData>;

// ── The legacy /play pickers (FIX-1) ─────────────────────────────────────────────────────────────────────────────

/**
 * `GET /api/legacy/pickers`: exactly what the legacy `/play` page and the admin tournament form listed before P8 —
 * every active, visible legend (the old `/api/legends?isVisible=true&isActive=true` read, `id` = referenceId) and every
 * active opening, variants included (P1's old `/api/openings`, `{id: referenceId, eco, name}`). It does not apply the
 * catalogue's D8-15 visibility, slug or portrait rules: those govern the new Learn pages behind `learn-v3` /
 * `LEARN_PUBLIC_V3`, and the legacy pickers keep today's behaviour until P9 replaces the legacy `/play` (orchestrator
 * rule: the dev site behaves as today with the flags off).
 */
export const LegacyPickerLegend = z.object({
  id: Ref,
  name: z.string().max(200),
  era: z.string().max(100),
  profilePhotoUrl: z.string().max(2048).nullable(),
  description: z.string().max(500),
  playingStyle: z.string().max(2000).nullable(),
});
export type LegacyPickerLegend = z.infer<typeof LegacyPickerLegend>;

export const LegacyPickerOpening = z.object({ id: Ref, eco: z.string().max(8), name: z.string().max(200) });
export type LegacyPickerOpening = z.infer<typeof LegacyPickerOpening>;

export const LegacyPickersData = z.object({ legends: z.array(LegacyPickerLegend), openings: z.array(LegacyPickerOpening) });
export type LegacyPickersData = z.infer<typeof LegacyPickersData>;

// ── Lesson cards (P5's slot contract + `sub`) ────────────────────────────────────────────────────────────────────

/**
 * P5's frozen `LessonCard` `{slug, title, minutes, href}` (CT/http/train.ts) plus `sub`. Used by P8 surfaces only; the
 * P5 slots keep P5's shape (IC §0.19).
 */
export const CatalogLessonCard = z.object({
  slug: Slug,
  title: z.string().max(90),
  sub: z.string().max(90).optional(),
  minutes: z.number().int().min(1).max(60),
  href: z.string().startsWith("/learn/lessons/").max(140),
});
/** The plan's name (import it as `LessonCard` from this module); the OpenAPI component is `CatalogLessonCard`. */
export { CatalogLessonCard as LessonCard };
export type LessonCard = z.infer<typeof CatalogLessonCard>;

// ── Legend detail and lesson list for clients that do not render the pages (native N1, N2) ───────────────────────

/** A published lesson on the legend's page ("Famous games"): its start board and "Morphy vs … · Paris Opera 1858". */
export const LegendLesson = z.object({
  slug: Slug,
  title: z.string().max(80),
  sub: z.string().max(200),
  fen: z.string().max(100),
  orient: Color,
});
export type LegendLesson = z.infer<typeof LegendLesson>;

/** `GET /api/catalog/legends/{slug}`: what `/legends/<slug>` shows. */
export const LegendDetail = z.object({
  card: LegendCard,
  /** The last name token: "Morphy". */
  short: z.string().max(20),
  birthPlace: z.string().max(60).nullable(),
  /** The authored biography, else the short description. */
  bio: z.string().max(700).nullable(),
  /** Lichess theme keys plus "development" and "openLines". */
  themes: z.array(z.string()),
  /** In the legend's own order. */
  lessons: z.array(LegendLesson),
  /** The legend's playable positions in practice order; `title` is the row's text: "vs Anderssen, move 14". */
  positions: z.array(z.object({ position: PositionCard, title: z.string().max(80) })),
  articles: z.array(CatalogArticle).max(10),
});
export type LegendDetail = z.infer<typeof LegendDetail>;

export const LessonBrief = z.object({
  slug: Slug,
  title: z.string().max(80),
  idea: z.string().max(120),
  legendSlug: Slug,
  legendName: z.string(),
  legendShort: z.string().max(20),
  year: z.number().int(),
  /** The legend's initials. */
  initials: z.string().max(3),
  minutes: z.number().int().min(1).max(60),
});
export type LessonBrief = z.infer<typeof LessonBrief>;

/** `GET /api/catalog/lessons`: the learning path (≤ 5, in path order) and every published lesson. */
export const LessonsData = z.object({
  path: z.array(LessonBrief).max(5),
  /** By legend (the catalogue's legend order), then the legend's own lesson order. */
  lessons: z.array(LessonBrief),
});
export type LessonsData = z.infer<typeof LessonsData>;

// ── ADM-5 `POST /api/admin/positions/{slug}/verify` ──────────────────────────────────────────────────────────────

export const VerifyPositionBody = z.strictObject({
  sourcePgn: z.string().max(20_480).optional(),
  apply: z.boolean().default(false),
});
export type VerifyPositionBody = z.infer<typeof VerifyPositionBody>;

export const VerifyComputed = z.object({
  startPly: z.number().int().min(0).nullable(),
  prefixSans: z.string().max(2400).nullable(),
  legendMoveUci: z.string().max(5).nullable(),
  legendMoveSan: z.string().max(10).nullable(),
  legendMateMove: z.number().int().nullable(),
  ecoCode: EcoCode.nullable(),
  openingName: z.string().max(200).nullable(),
});
export type VerifyComputed = z.infer<typeof VerifyComputed>;

/** Admin only (`no-store`): the computed legend move is shown to the admin who verifies the position. */
export const VerifyPositionResult = z.object({
  ok: z.boolean(),
  issues: z.array(z.string().max(300)),
  computed: VerifyComputed,
  applied: z.boolean(),
});
export type VerifyPositionResult = z.infer<typeof VerifyPositionResult>;

// ── ADM-6 `GET /api/admin/legends` ───────────────────────────────────────────────────────────────────────────────

export const AdminLegendsQuery = z.strictObject({ cursor: CursorParam, limit: Limit(100, 100) });
export type AdminLegendsQuery = z.infer<typeof AdminLegendsQuery>;

/** The columns today's admin pages read (hidden legends included). `id` and `referenceId` are both the ref. */
export const AdminLegendRow = z.object({
  id: Ref,
  referenceId: Ref,
  slug: Slug.nullable(),
  name: z.string().max(120),
  era: z.string().max(60),
  eraKey: EraKey.nullable(),
  profilePhotoUrl: z.string().max(500).nullable(),
  peakRating: z.number().int().nullable(),
  nationality: z.string().max(120).nullable(),
  shortDescription: z.string().max(1000).nullable(),
  playingStyle: z.string().max(1000).nullable(),
  birthYear: z.number().int().nullable(),
  deathYear: z.number().int().nullable(),
  achievements: z.unknown().nullable(),
  famousGames: z.unknown().nullable(),
  isActive: z.boolean(),
  isVisible: z.boolean(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AdminLegendRow = z.infer<typeof AdminLegendRow>;

export const AdminLegendsData = z.array(AdminLegendRow).max(100);
export type AdminLegendsData = z.infer<typeof AdminLegendsData>;

// ── INT-R `POST /api/internal/revalidate` ───────────────────────────────────────────────────────────────────────

/** `legends`, `legend:paul-morphy`, `openings:c`, `catalog-version` (plan §7.4, §8.11). */
export const CatalogTag = z.string().regex(/^[a-z-]+(:[a-z0-9-]+)?$/).max(110);
export type CatalogTag = z.infer<typeof CatalogTag>;

export const RevalidateBody = z.strictObject({ v: z.literal(1), tags: z.array(CatalogTag).min(1).max(20) });
export type RevalidateBody = z.infer<typeof RevalidateBody>;

export const RevalidateResult = z.object({ revalidated: z.array(CatalogTag) });
export type RevalidateResult = z.infer<typeof RevalidateResult>;
