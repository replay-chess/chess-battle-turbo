// `/@{username}` signed in (middleware rewrites it to `/u/{username}`; phase-10 plan §4.1-§4.2, §5.2, D1, D2, D8).
// `account-v3` off for the viewer → 404 (the route does not exist yet). The page decides:
//   - own handle: the live DAL (all sources, private allowed, strengths): header, then one parallel batch;
//   - another player: the public body from the ONE data-cache loader (`getPublicPlayer`, tag `player:{key}`, 0 DB on a
//     hit) plus ONE per-viewer statement (blocks both ways + h2h), the presence ticket signed in memory;
//   - a handle renamed in the last 90 days → 308 to `/@{new}`; unknown → not-found.tsx (404, with suggestions).
// `?as=public` on the own handle renders what another member sees. The data seeds `qk.players.public(u)` and
// `qk.players.viewer(u)` through HydrationBoundary; tabs fetch their own data on first activation.
// No route-level loading.tsx: it would wrap this page in a Suspense boundary, so the 404 and 308 above would arrive
// after the streamed shell as HTTP 200. The gate (handle, flag, own/missing/renamed) runs before the first byte; the
// rest renders inside the page's own <Suspense> with the profile skeleton (the `loading` state while navigating).
import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { HydrationBoundary } from "@tanstack/react-query";
import { usernameKeyOf, USERNAME_RE } from "@repo/contracts/http/profile.rules";
import { ProfileScreen } from "@/features/profile/ProfileScreen";
import { ProfileSkeleton } from "@/features/profile/ProfileSkeleton";
import { gamesFilterOf, poolOf, tabOf } from "@/features/profile/model";
import { qk } from "@/lib/api/keys";
import { requestNow } from "@/lib/api/now";
import { getViewer } from "@/lib/auth/viewer";
import { getPublicPlayer, loadOwnProfile, playerViewerOf, readOwnUsername, readViewerRelation } from "@/lib/data/players";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { presenceTicketFor } from "@/lib/services/players-route";
import { BASE_URL } from "@/lib/seo";

type Params = Promise<{ username: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const dynamic = "force-dynamic";

function handleOf(raw: string): string | null {
  let u: string;
  try {
    u = decodeURIComponent(raw).replace(/^@/, "");
  } catch {
    return null;
  }
  return USERNAME_RE.test(u) ? u : null;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const u = handleOf((await params).username);
  return {
    title: u ? `@${u}` : "Player",
    robots: { index: false, follow: false },
    ...(u ? { alternates: { canonical: `${BASE_URL}/@${u}` } } : {}),
  };
}

export default async function PlayerPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const username = handleOf((await params).username);
  const viewer = await getViewer();
  if (!username) notFound();
  if (!viewer) redirect(`/p/${encodeURIComponent(username)}`);
  const flags = await getFlags(viewer);
  if (!flags["account-v3"]) notFound();
  const sp = await searchParams;
  const db = rawDb(prisma);
  const now = await requestNow();
  const key = usernameKeyOf(username);
  const ownName = await readOwnUsername(db, viewer.id);
  const asPublic = (Array.isArray(sp.as) ? sp.as[0] : sp.as) === "public";
  const ownArchive = viewer.entitlement.member || (viewer.entitlement.state === "lapsed" && flags["review-lapsed-read"]);

  if (ownName && usernameKeyOf(ownName) === key && !asPublic) {
    if (ownName !== username) permanentRedirect(`/@${ownName}`);
    return (
      <Suspense fallback={<ProfileSkeleton />}>
        <OwnProfile viewerId={viewer.id} username={ownName} sp={sp} now={now} ownArchive={ownArchive} member={viewer.entitlement.member} />
      </Suspense>
    );
  }

  const result = await getPublicPlayer(db, key, now);
  if (result.kind === "renamed") permanentRedirect(`/@${result.username}`);
  if (result.kind === "missing") notFound();
  return (
    <Suspense fallback={<ProfileSkeleton />}>
      <OtherProfile viewer={viewer} result={result} sp={sp} now={now} />
    </Suspense>
  );
}

type Viewer = NonNullable<Awaited<ReturnType<typeof getViewer>>>;
type Found = Extract<Awaited<ReturnType<typeof getPublicPlayer>>, { kind: "found" }>;
type Sp = Record<string, string | string[] | undefined>;

async function OwnProfile(props: { viewerId: bigint; username: string; sp: Sp; now: Date; ownArchive: boolean; member: boolean }) {
  const { sp } = props;
  const own = await loadOwnProfile(rawDb(prisma), props.viewerId, props.now);
  if (!own) notFound();
  return (
    <ProfileScreen
      mode="own"
      username={props.username}
      ownBody={own.body}
      initialTab={tabOf(sp)}
      initialPool={poolOf(sp, own.body.overview?.defaultPool ?? "blitz")}
      initialFilter={gamesFilterOf(sp, true)}
      ownArchive={props.ownArchive}
      member={props.member}
    />
  );
}

async function OtherProfile({ viewer, result, sp, now }: { viewer: Viewer; result: Found; sp: Sp; now: Date }) {
  const db = rawDb(prisma);
  const body = result.body;
  const self = result.userId === viewer.id.toString();
  const relation = self ? null : await readViewerRelation(db, viewer.id, BigInt(result.userId));
  const viewerBits = self
    ? null
    : playerViewerOf({
        viewer: { ref: viewer.ref, member: viewer.entitlement.member },
        target: { ref: result.ref, visibility: result.access === "limited" ? "PRIVATE" : "PUBLIC", isActive: true },
        relation: relation!,
        presenceTicket: (allowed) => (allowed ? presenceTicketFor(viewer.ref, result.ref, now) : null),
        now,
      });
  const qc = getServerQueryClient();
  qc.setQueryData(qk.players.public(body.player.username), body);
  if (viewerBits) qc.setQueryData(qk.players.viewer(body.player.username), viewerBits);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <ProfileScreen
        mode="other"
        username={body.player.username}
        publicBody={body}
        viewer={viewerBits}
        initialTab={tabOf(sp)}
        initialPool={poolOf(sp, body.overview?.defaultPool ?? "blitz")}
        initialFilter={gamesFilterOf(sp, false)}
        ownArchive={false}
        member={viewer.entitlement.member}
      />
    </HydrationBoundary>
  );
}
