"use client";

// The coach screen's client root (phase-07 plan §4.1–§4.4, §5.2–§5.4): `/review/[ref]/coach` (scope `game`) and
// `/coach` (scope `general`), rendered by P7-G's RSC pages inside their HydrationBoundary, and by `/dev/ui/coach` on
// fixtures. Props are frozen for P7-G: `{ scope, gameRef?, plyView, initialQ?, from? }`.
//
// Data: the ply-free context `qk.coach.context({scope, gameRef?})` (seeded by the page; 60 s stale, focus refetch for
// the quota) and the thread `qk.coach.thread(ref)` (infinite, page 0 from the context, older pages by scrolling up);
// the per-ply view is the `plyView` prop (D20). Asking is useCoachStream; the reducer is coachMachine.ts.
//
// Layout: BoardStage (one viewport) with the opponent bar, the board and the member's bar in the column, and the
// CoachPanel as the aside (desktop, iPad landscape) or the docked sheet (phones, iPad portrait) — all by container
// queries in coach.css, so the first render never depends on JS. `data-testid="coach-root"` carries `data-phase` (the
// machine's phase) and `data-board-state` (the board's design state).
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CoachContext, CoachFeedback, CoachMessageView, CoachSuggestion, PlyView } from "@repo/contracts/http/coach";
import { Board } from "@/components/board/Board";
import type { BoardMove, Sq } from "@/components/board/types";
import { BoardStage } from "@/components/layout/BoardStage";
import { ShellBackOverride } from "@/components/shell/back-override";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { Button } from "@/components/ui/button";
import { SkeletonBoard, SkeletonRegion, SkeletonText } from "@/components/ui/skeleton";
import { notify } from "@/components/ui/toast";
import type { NarrationState, Narrator } from "@/features/review/narration";
import { coachOpenSource, coachPlyBucket, messageAgeSec, trackCoach } from "@/lib/analytics/coach-events";
import { qk } from "@/lib/api/keys";
import { reviewPlyOf } from "@/lib/coach/links";
import { retryReviewRequest } from "@/lib/api/mutations/review";
import { meQuery } from "@/lib/api/queries/me";
import { useFlag } from "@/lib/flags/client";
import { useAnalysisEvents } from "@/lib/realtime/handlers/analysis";
import { useEntitlementEvents } from "@/lib/realtime/handlers/entitlement";
import { coachBoardView, coachDests, whatIfAsk } from "./boardOverlay";
import { drawableAnnotation } from "@/lib/coach/drawable";
import type { Annotation } from "@repo/contracts/http/coach";
import { saveAiPermission, type AiPermissionAnswer } from "./ai-permission";
import { boardMover, boardState, canAsk, isBusy, liveRefs, type CoachInit } from "./coachMachine";
import { bubbleOfMessage, bubbleOfTurn, type BubbleActions, type BubbleView } from "./CoachBubble";
import { CoachPanel, contextLabel, GENERAL_LABEL, sheetLabel, type CoachBack } from "./CoachPanel";
import { judgementKey } from "./ExplainCard";
import { draftKey, readDraft, sessionDraftStorage, useCoachDraft } from "./useCoachDraft";
import { useCoachKeys, type CoachKey } from "./useCoachKeys";
import { entitlementEnded, reasonOfEntitlement, useCoachRuntime, useCoachStream, type ThreadData } from "./useCoachStream";
import { WhatIfMarker } from "./WhatIfMarker";
import "./coach.css";

// The empty and error states load when shown (§9.1 route budget): a member with games never needs them.
const EmptyState = dynamic(() => import("@/components/ui/empty-state").then((m) => m.EmptyState));
const AiPermissionDialog = dynamic(() => import("./AiPermissionDialog"), { ssr: false });

function subscribeOnline(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/** `navigator.onLine` as a store (the server snapshot is online), as the shell's OnlineChip reads it. */
function useNavigatorOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

export type CoachScreenProps = {
  scope: "game" | "general";
  gameRef?: string;
  plyView: PlyView | null;
  /** `?q=`: sent once on load, then removed from the URL (§4.2.1). */
  initialQ?: string;
  /** `?from=`: analytics only. */
  from?: string;
};

export const CONTEXT_STALE_MS = 60_000;
export const CONTEXT_GC_MS = 10 * 60_000;
export const THREAD_GC_MS = 30 * 60_000;
/** A hidden tab ends the answer in progress after this long (§5.3). */
export const HIDDEN_STOP_MS = 60_000;
export const WHAT_IF_HINT = "Play a move to ask “What if…?”";
export const ILLEGAL_HINT = "That move isn’t legal here.";

type ContextKey = { scope: "game"; gameRef: string } | { scope: "general" };

function contextKeyOf(scope: "game" | "general", gameRef: string | undefined): ContextKey {
  return scope === "game" && gameRef ? { scope: "game", gameRef } : { scope: "general" };
}

const NO_DESTS = (): Sq[] => [];
const NO_MOVE = (): void => undefined;
const OFF_NARRATION: NarrationState = { status: "off", sentence: -1, spokenChars: 0, totalChars: 0, rate: 1 };
const noopSubscribe = () => () => undefined;

export function CoachScreen(props: CoachScreenProps) {
  const runtime = useCoachRuntime();
  const key = contextKeyOf(props.scope, props.gameRef);
  const noGames = props.scope === "general" && props.plyView === null;
  const query = useQuery({
    queryKey: qk.coach.context(key),
    queryFn: ({ signal }) => runtime.transport.context(key, signal),
    staleTime: CONTEXT_STALE_MS,
    gcTime: CONTEXT_GC_MS,
    enabled: !runtime.demo && !noGames,
    refetchOnWindowFocus: !runtime.demo,
    meta: { object: "the coach", errorUi: "inline", paywall: "inline", rateLimitUi: "inline" },
  });
  if (noGames) return <CoachNoGames />;
  if (!query.data) {
    if (query.isError) {
      return (
        <div className="grid place-items-center p-6" data-testid="coach-load-error">
          <EmptyState
            title="The Coach Couldn’t Load"
            body="Check your connection and try again."
            primary={
              <Button variant="primary" onClick={() => void query.refetch()}>
                Try Again
              </Button>
            }
          />
        </div>
      );
    }
    return <CoachSkeleton />;
  }
  // A new position (a new URL: a ply change, the analysis finishing) starts a new screen over the same thread.
  const screenKey = `${props.plyView?.ply ?? "none"}:${props.plyView?.position.fen ?? ""}:${query.data.analysis.status}`;
  return <CoachLoaded key={screenKey} {...props} context={query.data} contextKey={key} />;
}

/** `/coach` with no analysed game (§4.3): the page empty state; no client query. */
export function CoachNoGames() {
  return (
    <div className="grid min-h-0 place-items-center overflow-auto p-6" data-testid="coach-no-games">
      <EmptyState
        title="The Coach Needs a Game to Look At"
        body="Play a game or import yours, and the coach will go through it with you."
        primary={
          <Button variant="primary" asChild>
            <a href="/play">Play a Game</a>
          </Button>
        }
        secondary={
          <a href="/settings/connected" className="underline underline-offset-3">
            Import Games
          </a>
        }
      />
    </div>
  );
}

/** loading.tsx (§4.2.3 `loading`): the board column and aside skeletons and a disabled composer. */
export function CoachSkeleton() {
  return (
    <div data-rc-coach="" style={{ display: "contents" }} data-testid="coach-skeleton">
      <SkeletonRegion label="Loading the coach…" className="grid min-h-0 [grid-template:minmax(0,1fr)/minmax(0,1fr)]">
        <BoardStage
          label="Board"
          bars="labels"
          top={<span aria-hidden="true" className="co-pbar" />}
          bottom={<span aria-hidden="true" className="co-pbar" />}
          board={<SkeletonBoard className="size-full" />}
          aside={
            <div className="co-panel" aria-hidden="true">
              <div className="co-head" data-co-side="">
                <span className="co-h2">Ask the coach</span>
              </div>
              <div className="co-log">
                <SkeletonText lines={3} />
              </div>
              <div className="co-foot">
                <div className="co-form">
                  <input className="co-input" disabled placeholder="Ask about this position" tabIndex={-1} aria-hidden="true" />
                </div>
              </div>
            </div>
          }
        />
      </SkeletonRegion>
    </div>
  );
}

function CoachLoaded({
  scope,
  gameRef,
  plyView,
  initialQ,
  from,
  context,
  contextKey,
}: CoachScreenProps & { context: CoachContext; contextKey: ContextKey }) {
  const runtime = useCoachRuntime();
  const router = useRouter();
  const pathname = usePathname() ?? "/coach";
  const qc = useQueryClient();
  const me = useQuery({ ...meQuery, enabled: !runtime.demo });
  const voiceFlag = useFlag("coach-voice");
  const feedbackFlag = useFlag("coach-feedback");
  const voice = runtime.demo ? runtime.flags?.["coach-voice"] === true : voiceFlag;
  const feedback = runtime.demo ? runtime.flags?.["coach-feedback"] === true : feedbackFlag;
  const viewer = runtime.viewer ?? { name: me.data?.user.name ?? "You", timeZone: me.data?.user.timeZone ?? null };
  const navOnline = useNavigatorOnline();
  // False in the server render and the hydration pass, true after: time-relative text waits for the client.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const online = runtime.online ?? navOnline;
  const now = runtime.now ?? Date.now;
  // A game thread's bars show its players; the general thread's show the board's game (the newest analysed one).
  const barGame = context.game ?? context.latestGame ?? null;
  const opponent = barGame?.opponentName ?? null;
  // The member's name as the review shows it (an imported game: the provider handle), once the context carries it
  // (staging m6); until then the account name.
  const youName = (barGame as { userName?: string } | null)?.userName ?? viewer.name;
  const userColor = barGame?.userColor ?? plyView?.position.orient ?? "w";
  const ply = plyView?.ply ?? null;
  const entitlement = me.data?.entitlement;
  const lapsedOnLoad = !runtime.demo && entitlement !== undefined && !entitlement.member;

  const [init] = useState<CoachInit>(() => ({
    scope,
    gameRef: gameRef ?? context.game?.ref ?? null,
    threadRef: context.thread?.ref ?? null,
    plyView,
    analysisStatus: context.analysis.status,
    analysisPct: context.analysis.totalPlies > 0 ? (context.analysis.gradedPlies / context.analysis.totalPlies) * 100 : null,
    quota: context.quota,
    explain: plyView?.explain != null,
    online,
    paywallOnLoad: lapsedOnLoad && entitlement ? reasonOfEntitlement(entitlement) : null,
    draft: runtime.initialDraft,
    now: now(),
  }));
  const stream = useCoachStream({
    init,
    contextKey,
    threadTitle: opponent ? `Your game vs ${opponent}` : GENERAL_LABEL,
    ply,
  });
  const { state, dispatch } = stream;
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // ── draft: restored after hydration (the server has no sessionStorage), mirrored on change ──
  const dKey = draftKey(scope, gameRef);
  useEffect(() => {
    if (runtime.demo) return;
    const stored = readDraft(sessionDraftStorage(), dKey);
    if (stored && !initialQ) dispatch({ type: "INPUT", text: stored });
  }, [dKey, runtime.demo, initialQ, dispatch]);
  useCoachDraft(dKey, state.draft, !runtime.demo);

  // ── connectivity, quota from context refetches, analysis status ──
  useEffect(() => {
    dispatch({ type: "ONLINE", online });
  }, [online, dispatch]);
  const quota = context.quota;
  useEffect(() => {
    dispatch({ type: "QUOTA", now: now(), quota });
  }, [quota, dispatch, now]);

  // ── realtime: membership ended mid-session; analysis progress while not ready ──
  const streamRef = useRef(stream);
  useEffect(() => {
    streamRef.current = stream;
  });
  useEntitlementEvents({
    enabled: !runtime.demo,
    // The renew sheet replaces the page gate's redirect while the screen is open (§1.1 6, T9): no router.refresh().
    refreshOnGateChange: false,
    onEvent: (payload, effect) => {
      if (!payload.entitlement.member) entitlementEnded(streamRef.current, runtime.transport, payload.entitlement);
      else {
        streamRef.current.dispatch({ type: "ENTITLEMENT", now: now(), entitled: true });
        // Renewed: the page gate passes again, so the server-rendered shell (its membership / trial badge) can refresh
        // in place. A lapse keeps the old badge while the renew sheet is up (a refresh would redirect, P7-R33).
        if (effect.gateChanged) router.refresh();
      }
    },
  });
  useAnalysisEvents(gameRef ?? "", {
    enabled: !runtime.demo && scope === "game" && Boolean(gameRef) && state.analysis.status !== "done",
    onEvent: (name, payload) => {
      if (name === "analysis:progress") {
        const p = payload as { gradedPlies: number; totalPlies: number };
        if (p.totalPlies > 0) dispatch({ type: "ANALYSIS_PROGRESS", pct: (p.gradedPlies / p.totalPlies) * 100 });
      } else if (name === "analysis:done") {
        dispatch({ type: "ANALYSIS_DONE" });
        void qc.invalidateQueries({ queryKey: qk.coach.context(contextKey) });
        router.refresh();
      }
    },
  });

  // ── the thread (page 0 from the context; older pages from CO-2) ──
  const threadRef = state.threadRef;
  const thread = useInfiniteQuery({
    queryKey: qk.coach.thread(threadRef ?? "none"),
    queryFn: ({ pageParam, signal }) => runtime.transport.threadPage(threadRef ?? "", pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
    getPreviousPageParam: (first) => first.nextCursor ?? undefined,
    initialData:
      threadRef && context.thread?.ref === threadRef
        ? ({ pages: [{ items: context.messages, nextCursor: context.nextCursor }], pageParams: [null] } satisfies ThreadData)
        : undefined,
    enabled: Boolean(threadRef) && !runtime.demo,
    staleTime: Infinity,
    gcTime: THREAD_GC_MS,
    refetchOnWindowFocus: false,
    meta: { object: "the conversation", errorUi: "inline" },
  });
  const live = liveRefs(state);
  const history = (thread.data?.pages ?? []).flatMap((pg) => pg.items).filter((m) => !live.has(m.ref));

  // ── the question sent from the palette (`?q=`), once ──
  const sentQ = useRef(false);
  useEffect(() => {
    if (sentQ.current || !initialQ) return;
    sentQ.current = true;
    if (canAsk(streamRef.current.state)) streamRef.current.ask({ kind: "typed", question: initialQ });
    if (!runtime.demo && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("q")) {
        url.searchParams.delete("q");
        router.replace(`${url.pathname}${url.search}`, { scroll: false });
      }
    }
  }, [initialQ, runtime.demo, router]);

  // ── a hidden tab ends the answer in progress after 60 s (§5.3) ──
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const onVis = () => {
      if (t) clearTimeout(t);
      t = null;
      if (document.visibilityState === "hidden") t = setTimeout(() => streamRef.current.stop(), HIDDEN_STOP_MS);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      if (t) clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // ── telemetry: opened, suggestions shown (once) ──
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    trackCoach("coach_opened", {
      source: coachOpenSource(from),
      scope,
      hasExplain: plyView?.explain != null,
      ply: scope === "game" && ply !== null ? coachPlyBucket(ply) : null,
      threadMessages: Math.min(10_000, context.messages.length),
      quotaState: context.quota.state,
    });
    const keys = (plyView?.suggestions ?? []).map((s) => s.key);
    if (keys.length > 0) trackCoach("coach_suggestion_shown", { keys, scope });
  }, [from, scope, plyView, ply, context]);

  // ── Listen (Web Speech, `coach-voice`): the speech module loads only with the flag on (§9.1 route budget) ──
  const [narrator, setNarrator] = useState<Narrator | null>(null);
  const [listenKey, setListenKey] = useState<string | null>(null);
  useEffect(() => {
    if (!voice) return;
    let n: Narrator | null = null;
    let gone = false;
    const stopAll = () => n?.stop();
    void import("@/features/review/narration").then(
      (m) => {
        const speech = m.browserSpeech();
        if (gone || !speech) return;
        n = new m.Narrator(speech);
        setNarrator(n);
        window.addEventListener("pagehide", stopAll);
      },
      () => undefined,
    );
    return () => {
      gone = true;
      window.removeEventListener("pagehide", stopAll);
      n?.destroy();
      setNarrator(null);
    };
  }, [voice]);
  const narration = useSyncExternalStore(narrator ? narrator.subscribe : noopSubscribe, narrator ? narrator.getSnapshot : () => OFF_NARRATION, () => OFF_NARRATION);
  const playing = narration.status === "playing";

  // ── phone sheet: expand, keyboard ──
  const [sheetExpanded, setSheetExpanded] = useState(false);
  // "Retry analysis" (§4.2.7): the button shows its loading state while the request runs.
  const [retryingAnalysis, setRetryingAnalysis] = useState(false);
  const [kbd, setKbd] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stackMode = () => {
    const stage = rootRef.current?.querySelector<HTMLElement>(".rc-stage__in");
    return stage ? getComputedStyle(stage).getPropertyValue("--rc-mode").trim() === "stack" : false;
  };
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const stack = stackMode();
      const layoutH = document.documentElement.clientHeight;
      setKbd(stack && Math.abs(vv.scale - 1) < 0.01 && vv.height < layoutH * 0.8);
    };
    onResize();
    vv.addEventListener("resize", onResize);
    return () => vv.removeEventListener("resize", onResize);
  }, []);

  // ── the board ──
  const [illegal, setIllegal] = useState(false);
  useEffect(() => {
    if (!illegal) return;
    const t = setTimeout(() => setIllegal(false), 2_500);
    return () => clearTimeout(t);
  }, [illegal]);
  const mover = boardMover(state);
  const board = plyView ? coachBoardView({ plyView, mover, whatIf: state.whatIf, shown: state.shown }) : null;
  const dests = board && mover ? coachDests(board.fen) : NO_DESTS;
  const onBoardMove = (m: BoardMove) => {
    if (!board) return;
    const ask = whatIfAsk(board.fen, { from: m.from, to: m.to, promotion: m.promotion });
    if (!ask) {
      setIllegal(true);
      return;
    }
    stream.ask({ kind: "whatif", question: ask.question, whatIfUci: ask.uci });
  };

  // ── actions ──
  const asker = canAsk(state);
  const explain = scope === "game" ? (plyView?.explain ?? null) : null;
  const suggestions = plyView?.suggestions ?? [];
  const pick = (s: CoachSuggestion) => stream.ask({ kind: "chip", chipKey: s.key, question: s.label });
  const explainNow = () => {
    if (!explain) return;
    stream.ask({ kind: "explain", question: explain.question });
    const j = judgementKey(explain.judgement);
    if (j) trackCoach("coach_explain_clicked", { ply: coachPlyBucket(explain.ply), judgement: j, cached: explain.cached });
  };
  const submit = () => {
    if (state.phase === "explain" && explain && state.draft === explain.question) explainNow();
    else stream.ask({ kind: "typed", question: state.draft });
  };
  // The review's `?ply` is the move on its board (the position after it), the coach's the position before its ply: back
  // to the same position is ply − 1 (−1 = the start; staging m1).
  const backHref = scope === "game" && gameRef ? `/review/${gameRef}${ply !== null ? `?ply=${reviewPlyOf(ply)}` : ""}` : null;
  const back: CoachBack = backHref
    ? { label: "Back to review", href: backHref }
    : {
        label: "Back",
        onBack: () => {
          if (window.history.length > 1) router.back();
          else router.push("/home");
        },
      };

  const copyText = (view: BubbleView) => {
    const text = view.sentences.map((s) => s.text).join(" ");
    const url = new URL(window.location.pathname, window.location.origin);
    if (ply !== null && scope === "game") url.searchParams.set("ply", String(ply));
    const payload = `${text}\n${url.toString()}`;
    const done = () => notify.success("Copied", { id: "coach:copy" });
    try {
      void navigator.clipboard?.writeText(payload).then(done, () => notify.error("Couldn’t copy the answer", { id: "coach:copy" }));
    } catch {
      notify.error("Couldn’t copy the answer", { id: "coach:copy" });
    }
    trackCoach("coach_copy", { messageAgeSec: messageAgeSec(view.createdAt, now()) });
  };

  const listenTo = (view: BubbleView) => {
    if (!narrator) return;
    if (listenKey === view.key && playing) {
      narrator.stop();
      return;
    }
    narrator.setText(view.sentences.map((s) => s.text));
    narrator.play();
    setListenKey(view.key);
    trackCoach("coach_listen", { messageAgeSec: messageAgeSec(view.createdAt, now()) });
  };

  const report = (ref: string, f: CoachFeedback) => {
    trackCoach("coach_feedback", { rating: f.rating, ...(f.reason ? { reason: f.reason } : {}) });
    if (threadRef) {
      qc.setQueryData<ThreadData>(qk.coach.thread(threadRef), (d) =>
        d ? { ...d, pages: d.pages.map((pg) => ({ ...pg, items: pg.items.map((m) => (m.ref === ref ? { ...m, rating: f.rating } : m)) })) } : d,
      );
    }
    notify.success("Thanks. We review flagged answers every month", { id: "coach:feedback" });
    runtime.transport.feedback(ref, f).catch(() => undefined);
  };

  /** The answer is about a ply other than the board's (a stored message of this thread asked at another move). */
  const answerElsewhere = (view: BubbleView) => view.ply != null && ply !== null && view.ply !== ply;
  /**
   * fix-r9 item 2 (staging c2ef30cd: on /coach a saved answer about 1…e5 drew e6→e5 on the board of the last game, "After
   * 10.Bxe7"): what an answer may draw on the board on screen. A stored answer with no position of its own (the account
   * thread) draws nothing; any other is checked against this board when it is read (drawableAnnotation: a legal move
   * here that its sentences name as this position's move), so answers stored before the server's rule are safe too.
   */
  const boardAnnotation = (view: BubbleView): Annotation | null => {
    if (!view.annotation || !plyView) return null;
    if (view.ply === null && scope === "general") return null;
    return drawableAnnotation(view.annotation, plyView.position.fen, view.sentences);
  };
  const goToPly = (p: number) => {
    if (runtime.demo || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("ply", String(p));
    for (const k of ["explain", "q"]) url.searchParams.delete(k);
    router.push(`${url.pathname}${url.search}`, { scroll: false });
  };

  const actionsFor = (view: BubbleView, retry: { turnId: string } | { message: CoachMessageView; question: string }): BubbleActions => ({
    canRetry: asker,
    onRetry: () => {
      if ("turnId" in retry) stream.retryTurn(retry.turnId);
      else stream.retryMessage(retry.message, retry.question);
    },
    shown: state.shown?.key === view.key,
    // fix-r8 (A7, staging 59201199: the ply-48 answer's arrows e2→g4, f2→f4, d4→d5 drawn on the ply-16 board): an answer
    // about another position never draws here; its button opens that position.
    showElsewhere: answerElsewhere(view),
    canShow: answerElsewhere(view) ? view.annotation !== null : boardAnnotation(view) !== null,
    onShow: () => {
      if (answerElsewhere(view)) {
        goToPly(view.ply!);
        return;
      }
      dispatch({ type: "SHOW_ON_BOARD", key: view.key, annotation: boardAnnotation(view) });
      if (state.shown?.key !== view.key) trackCoach("coach_show_on_board", { messageAgeSec: messageAgeSec(view.createdAt, now()) });
    },
    listening: voice && narrator ? listenKey === view.key && playing : null,
    onListen: () => listenTo(view),
    onCopy: () => copyText(view),
    onReport: feedback && view.ref ? (f: CoachFeedback) => report(view.ref!, f) : null,
  });

  /** The newest answer on screen (B, Space). */
  const lastAnswer = (): BubbleView | null => {
    for (let i = state.entries.length - 1; i >= 0; i--) {
      const e = state.entries[i]!;
      if (e.type === "turn" && e.status === "complete" && e.sentences.length > 0) return bubbleOfTurn(e);
    }
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i]!;
      if (m.role === "coach" && m.status === "complete" && m.sentences.length > 0) return bubbleOfMessage(m);
    }
    return null;
  };

  useCoachKeys({
    run: (k: CoachKey, target) => {
      switch (k) {
        case "focus": {
          const el = inputRef.current;
          if (!el || el.disabled) return false;
          el.focus();
          return true;
        }
        case "escape": {
          if (isBusy(state.phase)) {
            stream.stop();
            return true;
          }
          if (stackMode()) {
            if (sheetExpanded) setSheetExpanded(false);
            else if (target instanceof HTMLElement) target.blur();
            return true;
          }
          if (target === inputRef.current && inputRef.current) {
            inputRef.current.blur();
            return true;
          }
          if (backHref) router.push(backHref);
          else router.back();
          return true;
        }
        case "board": {
          const a = lastAnswer();
          const drawn = a && !answerElsewhere(a) ? boardAnnotation(a) : null;
          if (!a || !drawn) return false;
          dispatch({ type: "SHOW_ON_BOARD", key: a.key, annotation: drawn });
          return true;
        }
        case "listen": {
          const a = lastAnswer();
          if (!voice || !narrator || !a) return false;
          listenTo(a);
          return true;
        }
        case "explain":
          if (!explain || !asker) return false;
          explainNow();
          return true;
        default: {
          const s = suggestions[Number(k.slice(5)) - 1];
          if (!s || !asker) return false;
          pick(s);
          return true;
        }
      }
    },
  });

  // The member's answer to "Let the Coach Use AI?" (./AiPermissionDialog): a failed save rejects, and the dialog says so.
  const answerAi = async (answer: AiPermissionAnswer) => {
    if (!runtime.demo) await saveAiPermission(answer);
    if (answer === "allowed") stream.sendHeld();
    else dispatch({ type: "CLEAR_HELD" });
  };

  const reason = state.paywall?.reason ?? null;
  const renew = reason
    ? {
        reason,
        redirectUrl: pathname,
        onRenew: () => trackCoach("coach_paywall_renew_clicked", { reason }),
        onEngineLine: state.engineLine
          ? () => {
              dispatch({ type: "ENGINE_LINE", now: now() });
              trackCoach("coach_engine_line_clicked", { reason });
            }
          : null,
        onNotNow: () => {
          dispatch({ type: "DISMISS_SHEET" });
          trackCoach("coach_paywall_dismissed", { reason });
        },
        onReopen: () => dispatch({ type: "REOPEN_SHEET" }),
      }
    : null;

  const starterShown =
    state.entries.length === 0 && history.length === 0 && !state.explainOpen && (plyView?.starter?.sentences.length ?? 0) > 0 && state.phase !== "not_ready";
  const orient = board?.orientation ?? userColor;
  const topColor = orient === "w" ? "b" : "w";
  const topIsYou = topColor === userColor;
  const colourName = (c: "w" | "b") => (c === "w" ? "White" : "Black");
  const bar = (pos: "top" | "bottom") => {
    const color = pos === "top" ? topColor : orient;
    const you = pos === "top" ? topIsYou : !topIsYou;
    const name = you ? youName : (opponent ?? (scope === "general" ? "Your latest game" : "Opponent"));
    // §4.2.2: "name, rating, colour" ("tal_fan_77 1203 · Black"), the rating when the game has one.
    // The review bar's labels ("1203?", "≈800"), computed on the server (absent: the game has no rating).
    const rating = (you ? barGame?.userRatingLabel : barGame?.opponentRatingLabel) ?? null;
    return (
      <div className="co-pbar" data-testid={`coach-bar-${pos}`}>
        <span className="co-pbar__who">
          <span className="co-av" data-who={you ? "you" : "player"} aria-hidden="true">
            {initialsOf(name)}
          </span>
          <span className="co-pbar__name">{name}</span>{" "}
          <span className="co-pbar__meta co-mono">{rating !== null ? `${rating} · ${colourName(color)}` : colourName(color)}</span>
        </span>{" "}
        {pos === "top" ? (
          <span className="co-pbar__right co-mono" data-testid="coach-position-label">
            {plyView?.position.label ?? ""}
          </span>
        ) : state.whatIf ? (
          <WhatIfMarker question={state.whatIf.question} onClear={asker ? () => dispatch({ type: "CLEAR_WHATIF" }) : null} />
        ) : illegal ? (
          <span className="co-pbar__hint" role="status">
            {ILLEGAL_HINT}
          </span>
        ) : mover ? (
          <span className="co-pbar__hint">{WHAT_IF_HINT}</span>
        ) : null}
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      data-rc-coach=""
      style={{ display: "contents" }}
      data-testid="coach-root"
      data-phase={state.phase}
      data-board-state={boardState(state.phase)}
      data-scope={scope}
      data-starter={starterShown ? "" : undefined}
      data-sheet={sheetExpanded ? "expanded" : undefined}
      data-kbd={kbd ? "" : undefined}
      /* Round 9 clean-up: set once React has hydrated the screen, so a test types only into a live composer (the
         server render already carries a resting data-phase). */
      data-hydrated={hydrated ? "" : undefined}
    >
      {backHref ? <ShellBackOverride target={{ key: "review", href: backHref, label: "Review" }} /> : null}
      <TopBarTitle>Ask the coach</TopBarTitle>
      <BoardStage
        label="Board"
        bars="labels"
        top={bar("top")}
        bottom={bar("bottom")}
        board={
          board ? (
            <div className="co-board" data-testid="coach-board" data-props={boardState(state.phase)} data-input={board.mover ? "" : undefined}>
              <Board
                fen={board.fen}
                orientation={board.orientation}
                mover={board.mover}
                dests={dests}
                onMove={board.mover ? onBoardMove : NO_MOVE}
                onIllegal={() => setIllegal(true)}
                lastMove={board.lastMove}
                check={board.check}
                arrows={board.arrows}
                highlights={board.highlights}
                label={board.label}
                animationMs={120}
              />
            </div>
          ) : (
            <SkeletonBoard className="size-full" />
          )
        }
        aside={
          <CoachPanel
            scope={scope}
            plyView={plyView}
            state={state}
            history={history}
            hasOlder={thread.hasPreviousPage}
            loadingOlder={thread.isFetchingPreviousPage}
            loadOlder={() => void thread.fetchPreviousPage()}
            canAsk={asker}
            onPick={pick}
            onExplain={explainNow}
            actionsFor={actionsFor}
            onRetryAnalysis={
              scope === "game" && gameRef && !runtime.demo
                ? () => {
                    if (retryingAnalysis) return;
                    setRetryingAnalysis(true);
                    void retryReviewRequest(gameRef)
                      .then(
                        async () => {
                          await qc.invalidateQueries({ queryKey: qk.coach.context(contextKey) });
                          router.refresh();
                        },
                        () => notify.error("Couldn’t restart the review", { id: "coach:retry-analysis" }),
                      )
                      .finally(() => setRetryingAnalysis(false));
                  }
                : null
            }
            retryingAnalysis={retryingAnalysis}
            backHref={backHref}
            contextLabel={contextLabel(scope, plyView, opponent)}
            sheetLabel={sheetLabel(scope, plyView, opponent)}
            back={back}
            now={hydrated ? Math.max(stream.clock ?? 0, now()) : null}
            timeZone={viewer.timeZone}
            suggestions={suggestions}
            inputRef={inputRef}
            onInput={(text) => dispatch({ type: "INPUT", text })}
            onSubmit={submit}
            onStop={stream.stop}
            sheetExpanded={sheetExpanded}
            onToggleSheet={() => setSheetExpanded((v) => !v)}
            renew={renew}
          />
        }
      />
      {state.held ? <AiPermissionDialog open onClose={() => dispatch({ type: "CLEAR_HELD" })} onAnswer={answerAi} /> : null}
    </div>
  );
}

function initialsOf(name: string): string {
  // "tal_fan_77" → "TF", "Knight Owl" → "KO", "knightowl_88" → "KN" (number-only parts are skipped).
  const words = name
    .trim()
    .split(/[\s_.-]+/)
    .filter((w) => /^\p{L}/u.test(w));
  const letters = words.length >= 2 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? "").replace(/[^\p{L}]/gu, "").slice(0, 2);
  return letters.toUpperCase() || "?";
}
