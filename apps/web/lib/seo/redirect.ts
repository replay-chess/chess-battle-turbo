// Catalogue redirects and the public Learn switch, for TypeScript callers (phase-08 plan D8-5, §7.5, §12.1; IC §0.6).
//
// D8-5: a redirect is **307** on dev and test and **308 only in production**. A 308 is cached by browsers and crawlers
// for good, so it ships only with the production cut-over (P13). Two places issue them:
//   - pages (`/legends/<cuid>`, `/openings/<cuid>` → the slug URL, from the `[slug]` pages): `catalogRedirect(url)`;
//   - next.config.js `redirects()` (`/try`, `/openings?eco=X`, `/learn`): config/redirects/p08.mjs and the two `/try`
//     lines of config/redirects/p00-legacy.mjs, `permanent: env.APP_ENV === "production"`.
// Pages read `NEXT_PUBLIC_APP_ENV` (lib/env.ts `isProductionApp`, inlined at build); the config redirects read
// `APP_ENV` (as P3's config/redirects/p03.mjs does). Vercel sets both to the same value ("dev", "production"); the
// CI/test builds set `NEXT_PUBLIC_APP_ENV=test` and no `APP_ENV` (307). `permanentIn()` is the config rule for
// TypeScript, so a unit test pins the .mjs files to it.
//
// `learnPublicOn()` is config/rewrites/p08.mjs `learnPublicV3On()` for TypeScript (the sitemaps, the route classes'
// switch-dependent lists): `LEARN_PUBLIC_V3=on` at build/start serves the new (marketing)/(learn) pages; anything else
// keeps the legacy copies (and today's sitemaps).
import { permanentRedirect, redirect } from "next/navigation";
import { isProductionApp } from "@/lib/env";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Redirects a catalogue page to its canonical URL: 308 (`permanentRedirect`) in a production build, 307 (`redirect`)
 * everywhere else, unset `NEXT_PUBLIC_APP_ENV` included. Throws Next's redirect error, so call it from a server
 * component or route handler, outside any try/catch. `appEnv` is for tests only.
 */
export function catalogRedirect(url: string, appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV): never {
  if (isProductionApp(appEnv)) permanentRedirect(url);
  redirect(url);
}

/** True when the next.config.js catalogue redirects are permanent (308): `APP_ENV` is exactly "production". */
export function permanentIn(env: Env): boolean {
  return env.APP_ENV === "production";
}

/** The `LEARN_PUBLIC_V3` switch (config/rewrites/p08.mjs `learnPublicV3On`): exactly "on" (trimmed). */
export function learnPublicOn(env: Env = process.env): boolean {
  return (env.LEARN_PUBLIC_V3 ?? "").trim() === "on";
}
