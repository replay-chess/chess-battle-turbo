"use client";
// The Play hub `/play` (phase-09 plan §4.1, §5.3 hub row, §5.6 hub column, §10.1; boards V3PlayHub and its device
// variants). The client root: the selection (URL → prefs → constants, `hub-state.ts`), the four tabs and their
// options, the live preview, the CTA, the page keys and the hub telemetry. First paint comes from the server
// (`HubInitial`): no fetch on mount. States: default, search_empty, creating, error, limit (`loading` is
// `HubSkeleton`, the route's loading.tsx).
//
//   Legend → the P8 seam `legendPlayTarget()`: with `learn-v3` on (`initial.legendPractice`) P8's practice route
//            /play/legend/<slug>?entry=playhub&color= (study phase, the position's clock); off, POST /api/games from
//            the position, then /game/<ref>
//   Bot    → POST /api/games {mode: "BOT", start: initial, botElo, color, tc} → /game/<ref>
//   Friend → POST /api/challenges → /play/friend/<code> (+ ?to=<opponent>)
//   Online → /play/online?tc=&pos= (prefetched on intent; no request here). Always a random colour (fix-r25): the
//            Online tab shows no colour picker.
// Every option change is remembered through WP-H's store (`useSetPlayPref`: debounced PATCH, sibling tabs) and written
// to the URL with `history.replaceState`.
import { replaceUrlAfterRouter } from "@/lib/navigation/replace-url";
import { useGuardedPush } from "./useGuardedPush";
import { useEffect, useState } from "react";
import { useHydrated } from "@/lib/hooks/useHydrated";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { EventProps } from "@repo/analytics";
import type { GameCreateInput } from "@repo/contracts/http/games";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { ratingText } from "@repo/game-core/rating/display";
import { presetPool, presetSeconds } from "@repo/game-core/rules/timeClass";
import { BoardStage } from "@/components/layout/BoardStage";
import { useOnline } from "@/components/shell/use-online";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { conflictGameRef, useCreateChallenge } from "@/features/play/api/challenges";
import { ApiError, failureKindOf, type FailureKind } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { createBotGameOnce } from "@/lib/api/mutations/games";
import { filterPositions, legendPlayTarget } from "@/lib/play/legend-play";
import { RenewAction } from "@/lib/play/renew";
import { usePlayPrefs, useSetPlayPref, type PlayKey } from "@/lib/prefs/store";
import { useEntitlementEvents } from "@/lib/realtime/handlers/entitlement";
import { PLAY_HUB_SHORTCUTS, registerPageShortcuts } from "@/lib/shell/shortcuts";
import { BotStrength } from "./BotStrength";
import { ColourPicker } from "./ColourPicker";
import { FriendOptions } from "./FriendOptions";
import { useLiveGameBanner } from "./live-check";
import {
  colourLabel,
  CTA_LABELS,
  initialsOf,
  DAILY_CAP_TEXT,
  createErrorText,
  GONE_TEXT,
  HUB_TITLE,
  LIMIT_ENDED_TEXT,
  LIMIT_PAYMENT_TEXT,
  LIMIT_PAUSED_TEXT,
  LIMIT_TRIAL_TEXT,
  LEGEND_PRACTICE_NOTE,
  LIVE_GAME_NOTE,
  liveEngineNote,
  NOTES,
  PICK_POSITION_NOTE,
  OFFLINE_NOTE,
  onlineNote,
  summaryLine,
  opponentBar,
} from "./hub-copy";
import type { HubInitial } from "./hub-data";
import {
  applyChange,
  botGameBody,
  challengeBody,
  friendRatedEligible,
  friendSharePath,
  hubSearch,
  onlineHref,
  poolWord,
  prefsPatchOf,
  previewSide,
  resolveSelection,
  shownRatingPool,
  sideChoice,
  START_FEN,
  tabOfDigit,
  type HubChange,
  type HubOverrides,
  type HubSelection,
  type HubTab,
} from "./hub-state";
import { HubCta } from "./HubCta";
import { HubBar, HubBoard, HubStrip } from "./HubPreview";
import { HubPreviewCard } from "./HubPreviewCard";
import { HubSummaryCard } from "./HubSummaryCard";
import { HubTabs, type TabInput } from "./HubTabs";
import { LEGEND_SEARCH_ID, LegendPicker } from "./LegendPicker";
import { LiveGameBanner } from "./LiveGameBanner";
import { OnlineOptions } from "./OnlineOptions";
import { OpponentHint } from "./OpponentHint";
import { trackHub } from "./telemetry";
import { TimeControlPicker } from "./TimeControlPicker";
import { useHubKeys } from "./useHubKeys";
import "./hub.css";

export type HubUiState = "default" | "search_empty" | "creating" | "error" | "limit";

/** Why the last create failed (cleared by any option change or a new CTA). */
export type HubFailure =
  | { kind: "error"; gone: boolean; why?: FailureKind | null }
  | { kind: "limit"; reason: SubscriptionReason }
  | { kind: "rate"; error: unknown; daily: boolean };

/** `/dev/ui/play/hub`: a fixed state, no requests. */
export type HubDemo = { state?: "creating" | "error" | "limit"; reason?: SubscriptionReason; offline?: boolean; query?: string };

const SUBSCRIPTION_REASONS: readonly SubscriptionReason[] = ["trial_available", "trial_used", "expired", "payment_failed", "paused"];
const LIMIT_TEXT: Record<SubscriptionReason, string> = {
  trial_available: LIMIT_TRIAL_TEXT,
  trial_used: LIMIT_ENDED_TEXT,
  expired: LIMIT_ENDED_TEXT,
  payment_failed: LIMIT_PAYMENT_TEXT,
  paused: LIMIT_PAUSED_TEXT,
};

/** What a failed create means on the hub (§5.6 hub column). */
export function failureOf(err: unknown): HubFailure {
  if (err instanceof ApiError) {
    if (err.status === 402) {
      const r = err.reason as SubscriptionReason | undefined;
      return { kind: "limit", reason: r && SUBSCRIPTION_REASONS.includes(r) ? r : "expired" };
    }
    if (err.status === 404) return { kind: "error", gone: true };
    if (err.status === 429) return { kind: "rate", error: err, daily: err.details?.window === "day" };
  }
  return { kind: "error", gone: false, why: failureKindOf(err, typeof navigator === "undefined" || navigator.onLine !== false) };
}

function demoFailure(demo: HubDemo | undefined): HubFailure | null {
  if (demo?.state === "error") return { kind: "error", gone: false };
  if (demo?.state === "limit") return { kind: "limit", reason: demo.reason ?? "trial_used" };
  return null;
}

type Preview = { fen: string; name: string; sub: string; label: string; positionSlug: string | null };

const START_PREVIEW: Preview = { fen: START_FEN, name: "Standard start position", sub: "White to move", label: "Start position. Preview.", positionSlug: null };

function previewOf(sel: HubSelection, initial: HubInitial): Preview {
  const card = sel.position ? initial.positions.find((p) => p.slug === sel.position!.slug) : undefined;
  const legend = card ? { fen: card.fen, name: card.name, sub: card.sub, label: `${card.name}, ${card.sub}. Preview.`, positionSlug: card.slug } : null;
  switch (sel.tab) {
    case "legend":
      return legend ?? START_PREVIEW;
    case "bot":
      return START_PREVIEW;
    case "friend":
      return sel.friendStart === "legend" && legend ? legend : START_PREVIEW;
    case "online":
      return sel.onlinePos === "legend" && initial.pod
        ? { fen: initial.pod.fen, name: initial.pod.name, sub: initial.pod.sub, label: `${initial.pod.name}, ${initial.pod.sub}. Preview.`, positionSlug: initial.pod.slug }
        : START_PREVIEW;
  }
}

const lower = (pool: HubSelection["pool"]) => pool.toLowerCase() as "bullet" | "blitz" | "rapid";

/**
 * `notice`: an optional row above the tabs (plan §4.9 "Handoff to P11": the ended-membership row of V3PaywallSoft
 * `limit_reached`, whose CTAs open RenewSheet). Nothing passes it in P9; under the B26 default nothing renders.
 */
export function PlayHub({ initial, demo, notice }: { initial: HubInitial; demo?: HubDemo; notice?: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const prefs = usePlayPrefs();
  const setPref = useSetPlayPref();
  const browserOnline = useOnline();
  const online = demo?.offline ? false : browserOnline;
  const [over, setOver] = useState<HubOverrides>(initial.overrides);
  const [query, setQuery] = useState(demo?.query ?? "");
  const [failure, setFailure] = useState<HubFailure | null>(demoFailure(demo));
  const [flipped, setFlipped] = useState(false);
  const [navigating, setNavigating] = useState(false);
  // fix-r2 (F1): a game that started after this page rendered (a 409 already_in_game from the create): the banner and the
  // blocked CTAs follow it exactly as for a live game the server rendered.
  // fix-r3 (N1 and its follow-up): the banner follows the game live — checked against the game, dropped the moment the
  // game ends (the socket's games:changed, focus, a slow re-check), shown the moment one starts elsewhere.
  const [liveGame, setLiveGame] = useLiveGameBanner(initial.liveGame, !demo);
  // `data-ready` once hydrated: specs wait for it before a key or a click (server markup ignores both).
  // fix-r5 F13: the primary action of every tab waits for it too (lib/hooks/useHydrated.ts): HubCta `pending`.
  const hydrated = useHydrated();

  const ctx = { positions: initial.positions, legendPoolOn: initial.pod !== null, blitzRating: initial.ratings.BLITZ.known ? initial.ratings.BLITZ.rating : null };
  const sel = resolveSelection(over, prefs, ctx);
  const ratedSlugs = new Set(initial.ratedSlugs);
  const shown = filterPositions(initial.positions, query);
  const preview = previewOf(sel, initial);
  // The chip's pool is the pool of the time control on screen (fix-r2, staging 2026-12-04 m15: the Legend tab showed the
  // selected chip's pool "2711?" for a 5+3 position played at Blitz "2800"): a legend position's own clock included.
  const rating = initial.ratings[shownRatingPool(sel, initial.positions, initial.legendPractice)];

  const createGame = useMutation({
    // One Idempotency-Key per press (fix-r5 F1): never the key of an earlier, finished creation.
    mutationFn: (body: GameCreateInput) => createBotGameOnce(body),
    meta: { object: "the game", errorUi: "inline", paywall: "inline" },
  });
  const createChallenge = useCreateChallenge({ navigate: false, paywall: "inline" });
  const busy = demo?.state === "creating" || createGame.isPending || createChallenge.isPending || navigating;

  // The member renewed in another tab (or the trial started): the hub is usable again.
  useEntitlementEvents({
    enabled: failure?.kind === "limit" && !demo,
    onEvent: (_payload, effect) => {
      if (effect.entitled) setFailure(null);
    },
  });

  useEffect(() => registerPageShortcuts("play-hub", PLAY_HUB_SHORTCUTS), []);

  // One view per mount; the URL drops what it should not carry (an unknown value, `src`, an `@` in `opponent`).
  useEffect(() => {
    if (demo) return;
    trackHub("play_hub_viewed", { tab: sel.tab, source: initial.source, has_live_game: initial.liveGame !== null });
    const search = hubSearch(initial.overrides, sel.tab);
    // fix-r9: after Next's router patched history (a mount-time rewrite on a full load broke Back to this page).
    if (window.location.search !== search) replaceUrlAfterRouter(`${window.location.pathname}${search}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per page view, with the first render's values
  }, []);

  // The engine is prefetched while the Bot tab is shown (P2's hashed files, no work until a game starts). The prefetch
  // module itself is a lazy chunk: its manifest names the engine files, which `/play`'s first load must not carry.
  useEffect(() => {
    if (sel.tab === "bot" && !demo) void import("@/features/engine/prefetch").then((m) => m.prefetchEngine()).catch(() => undefined);
  }, [sel.tab, demo]);

  // legend_search: the length and the count only, never the text; debounced.
  useEffect(() => {
    if (demo || query.trim().length === 0) return;
    const t = setTimeout(() => trackHub("legend_search", { q_len: Math.min(80, query.trim().length), results: shown.length, mode: "local" }), 400);
    return () => clearTimeout(t);
  }, [query, shown.length, demo]);

  const change = (c: HubChange) => {
    if (busy) return;
    const next = applyChange(over, sel.tab, c);
    setOver(next);
    if (failure && failure.kind !== "limit") setFailure(null);
    const nextTab = c.key === "tab" ? c.value : sel.tab;
    if (!demo) window.history.replaceState(null, "", `${window.location.pathname}${hubSearch(next, nextTab)}`);
    const patch = prefsPatchOf(sel.tab, c);
    if (patch) for (const [k, v] of Object.entries(patch)) setPref(k as PlayKey, v as never);
  };

  const onTab = (tab: HubTab, input: TabInput) => {
    if (tab === sel.tab || busy) return;
    trackHub("play_tab_changed", { from: sel.tab, to: tab, input });
    change({ key: "tab", value: tab });
  };

  const fail = (err: unknown) => {
    setNavigating(false);
    const liveRef = err instanceof ApiError && err.details?.reason === "already_in_game" ? conflictGameRef(err) : null;
    if (liveRef) {
      trackHub("play_create_failed", { tab: sel.tab, code: "conflict" });
      setLiveGame({ ref: liveRef, opponentName: null });
      return;
    }
    const f = failureOf(err);
    setFailure(f);
    trackHub("play_create_failed", { tab: sel.tab, code: err instanceof ApiError ? err.code : "network" });
    if (f.kind === "error" && f.gone) router.refresh();
  };

  const legendAvailable = initial.positions.length > 0;
  // One live human game at a time (plan §4.1 banner; fix-r2 F1): Online's search and the Friend tab's new link are both
  // refused while the member plays one (queue:join, POST /api/challenges and accept all answer already_in_game).
  const liveBlocksOnline = (sel.tab === "online" || sel.tab === "friend") && liveGame !== null;
  // Play This Position plays only a position the member can see selected: none when the search hides the selection
  // (or every position), so a hidden earlier choice is never started by accident.
  const legendHidden = sel.tab === "legend" && (!sel.position || !shown.some((p) => p.slug === sel.position!.slug));
  const ctaDisabled = !online || failure?.kind === "limit" || failure?.kind === "rate" || liveBlocksOnline || legendHidden;
  const disabledNote = !online ? OFFLINE_NOTE : liveBlocksOnline ? LIVE_GAME_NOTE : legendHidden && legendAvailable ? PICK_POSITION_NOTE : null;
  // fix-r6 (staging M1): an engine game during a live human game is allowed (owner undecided) but never silent.
  const liveNotice = liveGame !== null && (sel.tab === "bot" || sel.tab === "legend") ? liveEngineNote(liveGame.opponentName) : null;
  const friendEligible = friendRatedEligible(sel, ratedSlugs);

  const ctaProps = (): EventProps<"play_cta_clicked"> => {
    const legendSlug = (s: string | null) => (s && /^[a-z0-9][a-z0-9-]{0,79}$/.test(s) ? s : null);
    switch (sel.tab) {
      case "legend":
        return { tab: "legend", tc: shownTc, pool: lower(presetPool(shownTc)), color: sel.color, position_mode: "legend", strength: null, rated: false, position_slug: legendSlug(preview.positionSlug) };
      case "bot":
        return { tab: "bot", tc: sel.tc, pool: lower(sel.pool), color: sel.color, position_mode: "start", strength: sel.strength, rated: false, position_slug: null };
      case "friend":
        return { tab: "friend", tc: sel.tc, pool: lower(sel.pool), color: sel.color, position_mode: sel.friendStart, strength: null, rated: sel.friendRated && friendEligible, position_slug: sel.friendStart === "legend" ? legendSlug(preview.positionSlug) : null };
      case "online":
        return { tab: "online", tc: sel.tc, pool: lower(sel.pool), color: sel.color, position_mode: sel.onlinePos, strength: null, rated: true, position_slug: sel.onlinePos === "legend" ? legendSlug(preview.positionSlug) : null };
    }
  };

  // Every CTA navigation: re-pushed once, then the button given back, if a navigation is superseded (useGuardedPush).
  const go = useGuardedPush(setNavigating);
  const toGame = (href: string) => go(href);

  const onCta = () => {
    if (busy || ctaDisabled || demo) return;
    setFailure(null);
    trackHub("play_cta_clicked", ctaProps());
    switch (sel.tab) {
      case "legend": {
        if (!sel.position) return;
        const target = legendPlayTarget(sel.position.slug, {
          color: sideChoice(sel.color),
          tc: presetSeconds(sel.tc),
          from: "playhub",
          practice: initial.legendPractice,
        });
        if (target.kind === "navigate") {
          go(target.href);
          return;
        }
        createGame.mutate(target.body, {
          onSuccess: (game) => {
            queryClient.setQueryData(qk.games.detail(game.ref), game);
            toGame(target.gameHref(game.ref));
          },
          onError: fail,
        });
        return;
      }
      case "bot":
        createGame.mutate(botGameBody(sel), {
          onSuccess: (game) => {
            queryClient.setQueryData(qk.games.detail(game.ref), game);
            toGame(`/game/${encodeURIComponent(game.ref)}`);
          },
          onError: fail,
        });
        return;
      case "friend": {
        const body = challengeBody(sel, ratedSlugs);
        createChallenge.mutate(body, {
          onSuccess: (data) => {
            trackHub("challenge_created", { start_from: body.startFrom, tc: sel.tc, color: sel.color, rated_requested: sel.friendRated, rated: data.challenge.rated });
            go(friendSharePath(data.code, sel.opponent));
          },
          onError: fail,
        });
        return;
      }
      case "online":
        go(onlineHref(sel));
        return;
    }
  };

  useHubKeys({
    "tab-1": () => (onTab(tabOfDigit(1)!, "key"), true),
    "tab-2": () => (onTab(tabOfDigit(2)!, "key"), true),
    "tab-3": () => (onTab(tabOfDigit(3)!, "key"), true),
    "tab-4": () => (onTab(tabOfDigit(4)!, "key"), true),
    search: () => {
      if (sel.tab !== "legend" || !legendAvailable) return false;
      document.getElementById(LEGEND_SEARCH_ID)?.focus();
      return true;
    },
    primary: () => {
      if (ctaDisabled || busy) return false;
      onCta();
      return true;
    },
    flip: () => {
      setFlipped((f) => !f);
      return true;
    },
  });

  const searchEmpty = sel.tab === "legend" && query.trim().length >= 2 && shown.length === 0;
  const uiState: HubUiState = busy ? "creating" : failure?.kind === "limit" ? "limit" : failure ? "error" : searchEmpty ? "search_empty" : "default";

  const side = previewSide(sel.color);
  const orientation = flipped ? (side === "w" ? "b" : "w") : side;
  const engineSide = side === "w" ? "b" : "w";
  const legendCard = sel.position ? initial.positions.find((p) => p.slug === sel.position!.slug) : undefined;
  const opp = opponentBar({
    tab: sel.tab,
    strength: sel.strength,
    legendOpponent: legendCard && sel.color !== "random" ? (engineSide === "w" ? legendCard.whiteName : legendCard.blackName) : null,
    opponent: sel.opponent,
    rating: rating.rating,
  });
  const own = { initials: initialsOf(initial.user.name), name: initial.user.name, sub: "" };
  const ownRating = rating.known ? ratingText(rating.rating, rating.games) : undefined;
  // P8's practice route plays the position at its own clock: the Legend tab shows that clock, locked.
  const practiceTc = sel.tab === "legend" && initial.legendPractice ? (legendCard?.tc ?? null) : null;
  const shownTc = practiceTc ?? sel.tc;
  const note = sel.tab === "online" ? onlineNote(sel.pool) : sel.tab === "legend" && initial.legendPractice ? LEGEND_PRACTICE_NOTE : NOTES[sel.tab];
  const group = poolWord(practiceTc ? presetPool(practiceTc) : sel.pool);

  const banners = (
    <>
      {failure?.kind === "error" ? (
        <Banner
          tone="bad"
          live="assertive"
          data-testid="hub-error"
          action={
            failure.gone || ctaDisabled ? undefined : (
              <Button size="md" variant="secondary" onClick={onCta} data-testid="hub-error-retry">
                Retry
              </Button>
            )
          }
        >
          {failure.gone ? GONE_TEXT : createErrorText(failure.why ?? null)}
        </Banner>
      ) : null}
      {failure?.kind === "rate" && failure.daily ? (
        <Banner tone="warn" live="polite" data-testid="hub-daily-cap">
          {DAILY_CAP_TEXT}
        </Banner>
      ) : null}
      {failure?.kind === "limit" ? (
        <Banner
          tone="warn"
          live="polite"
          layout="note"
          data-testid="hub-limit"
          action={<RenewAction reason={failure.reason} redirectPath={`/play${hubSearch(over, sel.tab)}`} price={initial.price} size="md" variant="secondary" />}
        >
          {LIMIT_TEXT[failure.reason]}
        </Banner>
      ) : null}
    </>
  );

  return (
    <div className="hub-root" data-rc-hub="" data-testid="play-hub" data-state={uiState} data-tab={sel.tab} data-ready={hydrated ? "" : undefined}>
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={<HubBar kind="opponent" {...opp} clock={shownTc} testId="hub-opponent-bar" />}
        bottom={<HubBar kind="self" {...own} avatarUrl={initial.user.avatarUrl} rating={ownRating} clock={shownTc} testId="hub-own-bar" />}
        board={<HubBoard fen={preview.fen} label={preview.label} orientation={orientation} />}
        aside={
          <div className="hub-side">
            <HubStrip {...opp} clock={shownTc} />
            <HubPreviewCard
              fen={preview.fen}
              boardLabel={preview.label}
              orientation={orientation}
              tc={shownTc}
              group={group}
              name={preview.name}
              sub={preview.sub}
              opponentName={opp.name}
              opponentSub={opp.sub}
              colour={colourLabel(sel.color)}
            />
            <div className="hub-scroll rc-scroll" role="region" aria-label="Game options" tabIndex={0}>
              <h1 className="hub-h1">{HUB_TITLE}</h1>
              {liveGame ? <LiveGameBanner gameRef={liveGame.ref} opponentName={liveGame.opponentName} /> : null}
              {notice ? <div data-testid="hub-notice">{notice}</div> : null}
              <HubTabs tab={sel.tab} onTab={onTab} disabled={busy}>
                {banners}
                {sel.tab === "legend" ? (
                  <LegendPicker
                    all={initial.positions}
                    shown={shown}
                    selected={sel.position?.slug ?? null}
                    query={query}
                    onQuery={setQuery}
                    onSelect={(slug) => change({ key: "position", value: slug })}
                    disabled={busy}
                  />
                ) : null}
                {sel.tab === "bot" ? <BotStrength value={sel.strength} rating={ctx.blitzRating} disabled={busy} onChange={(v) => {
                  if (v === sel.strength) return;
                  trackHub("bot_strength_changed", { from: sel.strength, to: v, surface: "hub" });
                  change({ key: "strength", value: v });
                }} /> : null}
                {sel.tab === "friend" ? (
                  <FriendOptions
                    start={sel.friendStart}
                    onStart={(s) => change({ key: "from", value: s })}
                    legendName={legendCard ? `${legendCard.name}, ${legendCard.sub.split(" · ")[0]}` : null}
                    onChangeLegend={() => onTab("legend", "click")}
                    rated={sel.friendRated}
                    ratedEligible={friendEligible}
                    onRated={(v) => change({ key: "rated", value: v })}
                    disabled={busy}
                  />
                ) : null}
                {sel.tab === "online" ? <OnlineOptions pos={sel.onlinePos} onPos={(p) => change({ key: "pos", value: p })} legendAvailable={initial.pod !== null} disabled={busy} /> : null}
                <TimeControlPicker value={shownTc} onChange={(tc) => change({ key: "tc", value: tc })} disabled={busy || practiceTc !== null} />
                {sel.tab === "online" ? null : <ColourPicker value={sel.color} onChange={(c) => change({ key: "color", value: c })} disabled={busy} />}
                {sel.tab === "friend" && sel.opponent ? <OpponentHint opponent={sel.opponent} /> : null}
                <HubSummaryCard
                  fen={preview.fen}
                  boardLabel={preview.label}
                  orientation={orientation}
                  name={preview.name}
                  sub={preview.sub}
                  line={summaryLine({ tab: sel.tab, group, tc: shownTc, color: sel.color })}
                />
              </HubTabs>
            </div>
            <HubCta
              label={CTA_LABELS[sel.tab]}
              note={note}
              busy={busy}
              disabled={ctaDisabled}
              disabledNote={disabledNote}
              notice={liveNotice}
              onClick={onCta}
              pending={!hydrated && !demo}
              onIntent={sel.tab === "online" && !demo ? () => router.prefetch(onlineHref(sel)) : undefined}
              rateLimited={failure?.kind === "rate" ? failure.error : null}
              onRateReady={() => setFailure(null)}
            />
          </div>
        }
      />
    </div>
  );
}
