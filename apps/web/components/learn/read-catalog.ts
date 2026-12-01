// `readCatalog(load)`: a catalogue read for a static public Learn page (P8 plan D8-17, §9.3). When the build has no
// catalogue database (CI's verify job builds against an empty shadow database: "the build must not need a
// database"), a failed read during `next build` opts the page out of prerendering (`connection()`), so it renders on
// request from the cached volumes instead of failing the build or freezing an empty page behind `revalidate = false`.
// At runtime the error propagates to the route's error boundary or `notFound()` logic.
//
// Its own module on purpose: a page that imported it from OpeningsCatalogue.tsx also shipped the catalogue's client
// island (OpeningsSearch) in its first-load JS, unused (measured +20 kB on /openings/<slug>).
import "server-only";
import { connection } from "next/server";

export async function readCatalog<T>(load: () => Promise<T>, env: Readonly<Record<string, string | undefined>> = process.env): Promise<T> {
  try {
    return await load();
  } catch (err) {
    // NEXT_PHASE is set by `next build` itself (not a build input).
    if (env.NEXT_PHASE === "phase-production-build") await connection();
    throw err;
  }
}
