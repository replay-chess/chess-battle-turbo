"use client";
// `/t/[slug]/join?c=<code>&i=<tag>&autojoin=1` (phase-12 plan §4.2, §5.3; board V4TournamentJoin). The page (P12-E2)
// decides the first state on the server (TOU-12 + the viewer + TOU-7, `joinViewState`); this screen runs the join
// (TOU-4a, never optimistic: capacity), maps the answers to states (§5.3 step 3), runs `autojoin=1` once and drops the
// param, refetches the invite model once when the countdown reaches 0, and for a starting-soon join goes to the lobby
// after 1.5 s (a late entry goes straight to the arena).
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { InviteData, MyTournamentState } from "@repo/contracts/http/tournaments";
import { tournamentJoinPath, tournamentPath } from "@repo/contracts/http/tournaments.plain";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { renewHref } from "@/lib/play/renew";
import { clockTime, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { takeAutojoin, useAutojoinArming } from "../autojoin";
import { joinViewState, withAutojoin, type JoinViewState } from "../derive";
import { inviteQuery, joinFailureOf, useJoinTournament } from "../queries";
import { useNow } from "../useNow";
import { useLabelTimeZone } from "../useTimeZone";
import { JoinCard } from "../components/JoinCard";
import type { TournamentViewer } from "./types";
import "../tournaments.css";
import { trackTournament, useTournamentView } from "../telemetry";

/** After a starting-soon join the page moves to the lobby on its own (§4.2 `joined`). */
export const JOINED_TO_LOBBY_MS = 1_500;

export type JoinScreenProps = {
  slug: string;
  code: string | null;
  tag: string | null;
  /** TOU-12 (or the page's equivalent for a public tournament without a code); null → not found. */
  invite: InviteData | null;
  me: MyTournamentState | null;
  viewer: TournamentViewer;
  autojoin: boolean;
  /** The inviter is someone the viewer blocked: never show the "invited by" line (§11.4). */
  hideInviter?: boolean;
  demo?: { state: JoinViewState; frozenNow: number };
};

/** The join failure as the `tournament_join_failed` code (§10.1). */
const JOIN_FAILURE_CODE = {
  full: "tournament_full",
  closed: "registration_closed",
  not_found: "invite_required",
  paywalled: "paywall",
  maintenance: "maintenance",
  rate_limited: "error",
  error: "error",
} as const satisfies Record<ReturnType<typeof joinFailureOf>, string>;

export function JoinScreen({ slug, code, tag, invite: initialInvite, me, viewer, autojoin, hideInviter = false, demo }: JoinScreenProps) {
  const router = useRouter();
  const qc = useQueryClient();
  const join = useJoinTournament(slug);
  const inviteQ = useQuery({ ...inviteQuery(code ?? "", tag), initialData: initialInvite ?? undefined, enabled: !demo && !!code && !!initialInvite });
  const fetched = demo ? initialInvite : (inviteQ.data ?? initialInvite);
  // A blocked inviter (the page decided on the server) stays hidden after the client's TOU-12 refetch.
  const invite = fetched && hideInviter ? { ...fetched, inviter: null } : fetched;
  const serverNow = invite?.serverNow ?? null;
  const now = useNow({ serverNow, frozenNow: demo?.frozenNow });
  const labelZone = useLabelTimeZone(viewer.timeZone); // fix-r16 item 4: no #418 from the zone

  const [override, setOverride] = useState<JoinViewState | null>(null);
  const [retryUntil, setRetryUntil] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const base: JoinViewState = invite ? joinViewState({ joinState: invite.joinState, viewer: viewer.kind, me }) : "not_found";
  const state: JoinViewState = demo ? demo.state : join.isPending ? "joining" : (override ?? base);

  const here = tournamentJoinPath(slug, code, tag);
  const back = withAutojoin(here);
  const lateEntry = invite?.joinState === "late_entry";
  useTournamentView(demo || !invite ? null : slug, "tournament_invite_opened", {
    state: invite?.joinState ?? "open",
    signed_in: viewer.kind !== "signed_out",
    entitled: viewer.kind === "member",
    has_inviter: !!invite?.inviter,
  });

  const run = () => {
    if (demo || join.isPending) return;
    setOverride(null);
    trackTournament("tournament_join_clicked", { from: lateEntry ? "arena_late" : "invite" });
    join.mutate(code, {
      onSuccess: () => {
        if (lateEntry) {
          router.push(tournamentPath(slug));
          return;
        }
        setOverride("joined");
      },
      onError: (err) => {
        const f = joinFailureOf(err);
        trackTournament("tournament_join_failed", { code: JOIN_FAILURE_CODE[f] });
        if (f === "rate_limited" && err instanceof ApiError) {
          const after = Number(err.details?.retryAfterMs ?? err.details?.retryAfter ?? 0);
          setRetryUntil(now + (after > 0 ? (after < 1000 ? after * 1000 : after) : 10_000));
          setOverride(null);
          return;
        }
        if (f === "full" || f === "closed" || f === "not_found") setOverride(f);
        else if (f === "maintenance") setOverride("paused");
        else if (f === "paywalled") setOverride("paywalled");
        else setOverride("error");
      },
    });
  };

  // `autojoin=1` (after sign-in or checkout): run once when joinable, then drop the param so a reload never repeats it.
  // Only when this tab's own gated CTA armed it (./autojoin.ts): an outside link with `autojoin=1` shows the Join button.
  useAutojoinArming();
  const first = useRef({ run, base, kind: viewer.kind, autojoin, demo: !!demo, done: false, slug });
  useEffect(() => {
    const f = first.current;
    if (f.demo || !f.autojoin || f.done) return;
    f.done = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("autojoin");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    const armed = takeAutojoin(f.slug);
    if (armed && f.kind === "member" && (f.base === "default" || f.base === "starting_soon" || f.base === "late_entry")) f.run();
  }, []);

  // Joined while starting soon: the lobby in 1.5 s.
  const startsAt = invite ? Date.parse(invite.tournament.startsAt) : null;
  const soon = startsAt !== null && startsAt - now < 10 * 60_000;
  useEffect(() => {
    if (demo || override !== "joined" || !soon) return;
    const t = setTimeout(() => router.push(tournamentPath(slug)), JOINED_TO_LOBBY_MS);
    return () => clearTimeout(t);
  }, [override, soon, slug, router, demo]);

  // The polite line: "Starting soon" at 10 min, "Started" at 0 (never on the first render).
  const left = startsAt === null ? null : startsAt - now;
  const phaseMark = left === null ? null : left <= 0 ? "started" : left < 10 * 60_000 ? "soon" : "open";
  const prevMark = useRef(phaseMark);
  useEffect(() => {
    if (prevMark.current === phaseMark) return;
    prevMark.current = phaseMark;
    setAnnouncement(phaseMark === "started" ? C.started : phaseMark === "soon" ? C.startingSoonLive : "");
  }, [phaseMark]);

  const retryInMs = retryUntil === null ? null : Math.max(0, retryUntil - now);
  const minutesAgo = invite && invite.tournament.startsAt ? Math.max(0, Math.floor((now - Date.parse(invite.tournament.startsAt)) / 60_000)) : 0;

  return (
    <div className="tn-page" data-rc-lock="" data-testid="join-screen" data-state={state}>
      <div className="tn-wrap">
        <header className="tn-head">
          <div className="tn-head__tt">
            <span className="tn-lbl">{H.invite}</span>
            <h1 className="tn-h1">{state === "not_found" ? H.notFoundTitle : H.joinTitle}</h1>
          </div>
        </header>
        <div className="tn-blk">
          <JoinCard
            state={state}
            invite={invite}
            serverNow={serverNow}
            frozenNow={demo?.frozenNow}
            startsAtLabel={invite ? clockTime(invite.tournament.startsAt, labelZone) : ""}
            minutesAgo={minutesAgo}
            renewHref={renewHref("trial_used", back)}
            trialHref={renewHref("trial_available", back)}
            signInHref={`/sign-in?redirect_url=${encodeURIComponent(back)}`}
            roomHref={`/t/${encodeURIComponent(slug)}${code ? `?c=${encodeURIComponent(code)}` : ""}`}
            retryInMs={retryInMs}
            announcement={announcement}
            onJoin={run}
            onPaywall={(variant) => trackTournament("tournament_invite_paywall_clicked", { variant })}
            onCountdownZero={() => {
              if (demo) return;
              if (code) void qc.invalidateQueries({ queryKey: qk.tournaments.invite(code, tag) });
              else router.refresh();
            }}
          />
        </div>
      </div>
    </div>
  );
}
