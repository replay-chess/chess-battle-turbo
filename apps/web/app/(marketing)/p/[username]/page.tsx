// `/@{username}` logged out (middleware rewrites it to `/p/{username}`; phase-10 plan §4.3, §5.2 "Guest profile", D1):
// ISR (`revalidate = 60`, `dynamicParams`, no static params), marketing chrome, no session read. The page reads the
// same `getPublicPlayer(usernameKey)` loader as PLY-1 and the signed-in page (tag `player:{usernameKey}`), so a CDN
// hit costs 0 functions; a not-found handle is cached for the same 60 s. `noindex`, canonical `/@u`, Open Graph
// title/description and the generated image (opengraph-image.tsx). `account-v3` off (for anon) → 404.
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { usernameKeyOf, USERNAME_RE } from "@repo/contracts/http/profile.rules";
import { GuestProfile } from "@/features/profile/GuestProfile";
import { getPublicPlayer } from "@/lib/data/players";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { publicOrigin } from "@/lib/public-origin";

export const revalidate = 60;
export const dynamicParams = true;

export function generateStaticParams(): { username: string }[] {
  return [];
}

type Params = Promise<{ username: string }>;

function handleOf(raw: string): string | null {
  let u: string;
  try {
    u = decodeURIComponent(raw).replace(/^@/, "");
  } catch {
    return null;
  }
  return USERNAME_RE.test(u) ? u : null;
}

async function load(raw: string) {
  const username = handleOf(raw);
  if (!username) return null;
  if (!(await getFlags(null))["account-v3"]) return null;
  return getPublicPlayer(rawDb(prisma), usernameKeyOf(username), new Date());
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const result = await load((await params).username);
  if (!result || result.kind !== "found") return { title: "Player", robots: { index: false, follow: false } };
  const p = result.body.player;
  const title = `${p.displayName} (@${p.username}) | ReplayChess`;
  const description = [p.headline ? `${p.headline.label} ${p.headline.rating}` : null, p.gamesTotal !== null ? `${p.gamesTotal} games` : null]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    description: description || "A ReplayChess player",
    robots: { index: false, follow: false },
    alternates: { canonical: `${publicOrigin()}/@${p.username}` },
    openGraph: { title, description: description || "A ReplayChess player", url: `${publicOrigin()}/@${p.username}`, siteName: "ReplayChess" },
  };
}

export default async function GuestProfilePage({ params }: { params: Params }) {
  const result = await load((await params).username);
  if (!result || result.kind === "missing") notFound();
  if (result.kind === "renamed") permanentRedirect(`/@${result.username}`);
  return <GuestProfile body={result.body} />;
}
