"use client";

// The body of the (app) group's v3 404, loaded on demand by app/_p11/app-not-found.p11-on.tsx (phase-11 plan §4 S16
// "Routes": `notFound()` from any (app) page renders inside the real shell; boards V3Error404 `signed_in`,
// V3iPhoneError404, V3iPadPError404). Owner WP-D.
// Members (the shell): "Go home" → /home, the search asks /api/me/search (their own games too) through TanStack
// (`qk.search("member", q)`), and on iPad portrait "Or pick up where you left off" reads the device's snapshots and the
// cached Train payload (never a new request). Everyone else on the group's public pages (legends, openings, profiles):
// the marketing chrome, the public search, "Go home" → /.
import { useQueryClient } from "@tanstack/react-query";
import type { TrainToday } from "@repo/contracts/http/train";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { useChrome } from "@/components/shell/chrome-context";
import { NotFoundBody } from "@/components/system/NotFoundBody";
import { NotFoundPath } from "@/components/system/NotFoundPath";
import { NotFoundSearchMember } from "@/components/system/NotFoundSearchMember";
import { PickUpWhereYouLeftOff } from "@/components/system/PickUpWhereYouLeftOff";
import { qk } from "@/lib/api/keys";

function MemberPickUp() {
  const today = useQueryClient().getQueryData<TrainToday>(qk.train.today());
  const cachedDue = today?.due
    ? { due: today.due.shown, thumbs: today.due.preview.map((p) => ({ fen: p.fen, orient: p.orient, label: p.label })) }
    : null;
  return <PickUpWhereYouLeftOff heading="404" cachedDue={cachedDue} />;
}

export function AppNotFoundBody() {
  const chrome = useChrome();
  if (chrome === "shell") {
    return (
      <NotFoundBody
        kind="page"
        pathLine={<NotFoundPath prefix="404" variant="signed_in" />}
        search={<NotFoundSearchMember scope="member" signedIn />}
        homeHref="/home"
        after={<MemberPickUp />}
      />
    );
  }
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text">
      <MarketingTopNav />
      <main className="flex min-h-0 flex-1 flex-col">
        <NotFoundBody
          kind="page"
          pathLine={<NotFoundPath prefix="404" variant="signed_out" />}
          search={<NotFoundSearchMember scope="public" signedIn={false} />}
          homeHref="/"
        />
      </main>
      <MarketingFooter variant="compact" />
    </div>
  );
}
