"use client";

// The legend lesson player (phase-08 plan S7; boards V3LessonPlayer `narrating`, V3LessonGuess `guess`, and the iPhone,
// Android, iPad L/P variants). One viewport: BoardStage with the two player lines, the board and the panel (header,
// challenge chips, narration, guess actions, story, the move strip, the transport and the primary CTA); on phones and
// iPad portrait the top bar carries the title and Story, the panel is the sheet and the transport the control bar.
//
// State: TRN's pure reducer (`@repo/chess-training/lesson/machine`: watch → guess → wrong/answered → done, stars,
// LRN-2 events) and its drift-compensated autoplay. A resume starts at the row's `lastPly` (same content version only)
// with the earlier answers of that run kept (the server keeps them too, lib/learn/progress.server.ts). Writes go
// through `useLessonEvents` (the outbox kind `lessonEvents`); the UI never waits for them, except "Finish Lesson".
// Keys (plan S7): Space play/pause · ←/→ previous/next · H hint · S show me · Esc closes the story · Enter the primary
// CTA · 1/2/3 speed. Single keys follow the shell's gates (fine pointer, the Single-Key Shortcuts switch, no field, no
// modal); arrows, Space and Enter are left to a focused control or the board's grid.
import { BookOpen, CheckCircle2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useReducer, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import type { LESSON_FROM } from "@repo/analytics";
import type { LessonPayload } from "@repo/contracts/http/learn";
import { recallLesson, rememberLesson } from "./lesson-memory";
import { createAutoplay, createLessonReducer, lessonView, resumePoint, type LessonAction, type LessonSpeed } from "@repo/chess-training/lesson/machine";
import { Board } from "@/components/board/Board";
import type { BadgeKind, BoardBadge, BoardMove, Sq } from "@/components/board/types";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import { isEditableTarget, MODAL_OPEN_SELECTOR } from "@/lib/shell/key-target";
import { singleKeyEnabledNow } from "@/lib/shell/prefs";
import { ChallengeChips } from "./ChallengeChips";
import { GuessActions } from "./GuessActions";
import { LessonMoveStrip } from "./LessonMoveStrip";
import { LessonTransport } from "./LessonTransport";
import { NarrationText } from "./NarrationText";
import { StorySheet, StoryText, StoryToggle } from "./StoryPanel";
import { trackLesson } from "./lesson-telemetry";
import { initialLessonState, initialsOf, lessonHintStore, readLessonHints, shortTitle, writeLessonHints, type LessonProgressProp } from "./player-state";
import { useLessonEvents } from "./useLessonEvents";
import "./lesson.css";

export type LessonFrom = (typeof LESSON_FROM)[number];
export type { LessonProgressProp };

export type LessonPlayerProps = {
  payload: LessonPayload;
  progress: LessonProgressProp;
  from: LessonFrom | null;
  userRef: string;
  /** This page view's run (minted by the page so the first render is the same on the server and the client). */
  runId: string;
};

/** Actions that make a run active (a page view alone is not a start, plan §5.3 S7). */
const ACTIVATING: ReadonlySet<LessonAction["type"]> = new Set(["PLAY", "NEXT", "PREV", "MOVE", "HINT", "SHOW"]);

const RING = { wrong: "#a3412e", hint: "rgba(3,105,161,0.9)" } as const;
const BADGE: Record<string, { kind: BadgeKind; label: string }> = {
  best: { kind: "best", label: "Best move" },
  brilliant: { kind: "brilliant", label: "Brilliant move" },
  great_find: { kind: "great", label: "Great find" },
};

const destsMemo = new Map<string, Map<string, Sq[]>>();
function destsOf(fen: string): Map<string, Sq[]> {
  const hit = destsMemo.get(fen);
  if (hit) return hit;
  const out = new Map<string, Sq[]>();
  try {
    for (const m of new Chess(fen).moves({ verbose: true })) out.set(m.from, [...(out.get(m.from) ?? []), m.to as Sq]);
  } catch {
    // An unreadable position takes no input.
  }
  destsMemo.set(fen, out);
  if (destsMemo.size > 64) destsMemo.delete(destsMemo.keys().next().value as string);
  return out;
}

const NO_DESTS = (): Sq[] => [];
const NO_MOVE = (): void => undefined;

export function LessonPlayer({ payload, progress, from, userRef, runId }: LessonPlayerProps) {
  const router = useRouter();
  // fix-r9 item 3: Back / Forward to this render continue where this tab left it (lesson-memory.ts), paused.
  const [state, dispatch] = useReducer(createLessonReducer(payload), undefined, () => recallLesson(runId) ?? initialLessonState(payload, progress, runId, Date.now()));
  useEffect(() => {
    rememberLesson(runId, state);
  }, [runId, state]);
  const [activeRun, setActiveRun] = useState<string | null>(null);
  const stateRef = useRef(state);
  const autoplay = useRef<ReturnType<typeof createAutoplay> | null>(null);
  const view = lessonView(state, payload);
  const short = payload.legend.short;
  const completeHref = (run: string) => `/learn/lessons/${payload.slug}/complete?run=${run}${from ? `&from=${from}` : ""}`;

  const writes = useLessonEvents({
    userRef,
    slug: payload.slug,
    legendSlug: payload.legend.slug,
    onSynced: (run) => router.push(completeHref(run)),
    onConflict: () => router.refresh(),
  });

  // The autoplay clock reads the latest state; it is created once and synced after every render.
  useEffect(() => {
    stateRef.current = state;
  });
  useEffect(() => {
    const clock = createAutoplay(() => stateRef.current, (a) => dispatch(a));
    autoplay.current = clock;
    return () => clock.stop();
  }, []);
  useEffect(() => {
    autoplay.current?.sync();
  });

  // Hints used before leaving the page (player-state.ts): restored on a resume, cleared by a fresh run, and kept in
  // step with the open checkpoints' used hints.
  useEffect(() => {
    const store = lessonHintStore();
    if (resumePoint(progress, payload) === undefined) writeLessonHints(store, payload.slug, payload.contentVersion, []);
    else {
      const plies = readLessonHints(store, payload.slug, payload.contentVersion);
      if (plies.length > 0) dispatch({ type: "RESTORE_HINTS", plies });
    }
    // Once, on mount: a later resume is a new page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (state.hinted) writeLessonHints(lessonHintStore(), payload.slug, payload.contentVersion, state.hinted);
  }, [state.hinted, payload.slug, payload.contentVersion]);

  // Queue the run's events once it is active (the start first, then each new seq).
  useEffect(() => {
    if (activeRun === state.runId) writes.activate(state.runId, state.events);
  }, [activeRun, state.runId, state.events, writes]);

  function act(a: LessonAction): void {
    if (ACTIVATING.has(a.type) && activeRun !== state.runId) setActiveRun(state.runId);
    dispatch({ ...a, at: Date.now() } as LessonAction);
  }

  function toggleStory(): void {
    trackLesson("learn_lesson_story_toggled", { slug: payload.slug, open: !state.story });
    act({ type: "TOGGLE_STORY" });
  }
  function setSpeed(next: LessonSpeed | "cycle"): void {
    const speed: LessonSpeed = next === "cycle" ? (state.speed === 1 ? 1.5 : state.speed === 1.5 ? 2 : 1) : next;
    if (speed === state.speed) return;
    trackLesson("learn_lesson_speed_changed", { slug: payload.slug, speed });
    act({ type: "SET_SPEED", speed });
  }
  async function finish(): Promise<void> {
    if (await writes.finish(state.runId)) router.push(completeHref(state.runId));
  }
  function primary(): void {
    const k = view.primary.kind;
    if (k === "finish") void finish();
    else if (k === "pause") act({ type: "PAUSE" });
    else if (k === "play" || k === "resume") act({ type: "PLAY" });
  }
  function togglePlay(): void {
    if (state.playing) act({ type: "PAUSE" });
    else act({ type: "PLAY" });
  }

  // Keys.
  const keys = useRef({ primary, togglePlay, toggleStory, setSpeed, act, story: state.story, canHint: view.canHint });
  useEffect(() => {
    keys.current = { primary, togglePlay, toggleStory, setSpeed, act, story: state.story, canHint: view.canHint };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target) || document.querySelector(MODAL_OPEN_SELECTOR)) {
        if (e.key === "Escape" && keys.current.story) keys.current.act({ type: "CLOSE_STORY" });
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      const onControl = !!target?.closest('button, a[href], [role="grid"], [role="gridcell"], input, select, textarea, summary');
      const k = keys.current;
      if (e.key === "Escape" && k.story) {
        k.act({ type: "CLOSE_STORY" });
        return;
      }
      if (!onControl && (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Enter")) {
        e.preventDefault();
        if (e.key === " ") k.togglePlay();
        else if (e.key === "ArrowLeft") k.act({ type: "PREV" });
        else if (e.key === "ArrowRight") k.act({ type: "NEXT" });
        else k.primary();
        return;
      }
      if (e.shiftKey || window.matchMedia(COARSE_MQ).matches || !singleKeyEnabledNow()) return;
      const code = e.code || (e.key.length === 1 ? `Key${e.key.toUpperCase()}` : "");
      if (code === "KeyH") k.act({ type: "HINT" });
      else if (code === "KeyS") k.act({ type: "SHOW" });
      else if (code === "Digit1" || e.key === "1") k.setSpeed(1);
      else if (code === "Digit2" || e.key === "2") k.setSpeed(1.5);
      else if (code === "Digit3" || e.key === "3") k.setSpeed(2);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const legendIsWhite = payload.legendColor === "w";
  const legendName = legendIsWhite ? payload.whiteName : payload.blackName;
  const otherName = legendIsWhite ? payload.blackName : payload.whiteName;
  const guessing = state.phase === "guess" || state.phase === "wrong";
  const done = state.phase === "done";
  const rings: Partial<Record<Sq, string>> = {};
  for (const r of view.rings) rings[r.square as Sq] = RING[r.kind];
  const badgeInfo = view.badge ? (BADGE[view.badge.quality] ?? BADGE.best!) : null;
  const badges: BoardBadge[] = view.badge && badgeInfo ? [{ sq: view.badge.square as Sq, kind: badgeInfo.kind, label: badgeInfo.label }] : [];
  const movable = view.movable;
  const dests = movable ? (sq: Sq) => destsOf(view.fen).get(sq as Square) ?? [] : NO_DESTS;
  const meta = `${short} · ${payload.event} ${payload.year}`;
  const indexLine = `lesson ${payload.legendIndex.order} of ${payload.legendIndex.total}`;
  const transport = {
    playing: state.playing,
    canPlay: !guessing && !done,
    canPrev: view.canPrev,
    canNext: view.canNext,
    progress: view.progress,
    speed: state.speed,
    playLabel: state.playing ? "Pause" : view.primary.kind === "play" ? "Play Lesson" : "Resume",
    onPrev: () => act({ type: "PREV" }),
    onToggle: togglePlay,
    onNext: () => act({ type: "NEXT" }),
    onSpeed: () => setSpeed("cycle"),
  };
  const finishButton = (testId: string) => (
    <button type="button" className="ls-btn-p" onClick={() => void finish()} aria-keyshortcuts="Enter" data-testid={testId}>
      {view.primary.label}
    </button>
  );

  return (
    <div
      data-rc-lesson=""
      style={{ display: "contents" }}
      data-testid="lesson-player"
      data-phase={state.phase}
      data-ply={state.pl}
      data-playing={state.playing ? "" : undefined}
      data-run={state.runId}
    >
      <TopBarTitle>
        <span className="ls-topbar">
          {/* fix-r4 (staging 2026-12-15 m7, 360 px): the lesson's name gives way first; "· Challenge 1/3" stays whole */}
          <span className="ls-lbl ls-topbar__t" data-testid="lesson-topbar-title">
            <span className="ls-topbar__name">{shortTitle(payload.title)}</span>
            <span className="ls-topbar__ch">
              {" · "}
              <ChallengeLabel label={view.challenge.label.replace(" / ", "/")} />
            </span>
          </span>
          <button type="button" className="ls-topbar__ib" aria-label="Story" aria-pressed={state.story} onClick={toggleStory} data-testid="lesson-story-icon">
            <BookOpen aria-hidden="true" size={20} />
          </button>
        </span>
      </TopBarTitle>
      <BoardStage
        label="Lesson board"
        asideWidth="hub"
        bars="labels"
        top={
          <>
            <div className="ls-pbar ls-side">
              <span className="ls-pbar__who">
                <span className="ls-av" aria-hidden="true">
                  {initialsOf(otherName)}
                </span>
                <span className="ls-pbar__name">{otherName}</span>
                <span className="ls-pbar__side ls-mono">{legendIsWhite ? "Black" : "White"}</span>
              </span>
              <span className="ls-pbar__side ls-mono" data-testid="lesson-stars-line">
                {view.starsLine}
              </span>
            </div>
            <div className="ls-meta ls-stack">
              <span>{meta}</span>
              <span className="ls-mono" style={{ color: "var(--cb-text-soft)" }}>
                {view.starsLine}
              </span>
            </div>
          </>
        }
        bottom={
          <div className="ls-pbar">
            <span className="ls-pbar__who">
              <span className="ls-av" data-dark="" aria-hidden="true">
                {initialsOf(legendName)}
              </span>
              <span className="ls-pbar__name">{legendName}</span>
              <span className="ls-pbar__side ls-mono">{`${legendIsWhite ? "White" : "Black"} · you guess ${short === legendName ? "the" : "his"} moves`}</span>
            </span>
          </div>
        }
        board={
          <Board
            fen={view.fen}
            orientation={payload.orient}
            mover={movable}
            dests={dests}
            onMove={movable ? (m: BoardMove) => act({ type: "MOVE", uci: m.uci }) : NO_MOVE}
            lastMove={view.lastMove as readonly [Sq, Sq] | null}
            rings={rings}
            badges={badges}
            label={view.boardLabel}
            testId="lesson-board"
          />
        }
        aside={
          <section className="ls-panel" aria-label="Lesson">
            <header className="ls-head ls-side">
              <div className="ls-head__row">
                <h1 className="ls-h2">{payload.title}</h1>
                <StoryToggle open={state.story} onToggle={toggleStory} />
              </div>
              <span className="ls-lbl">{`${meta} · ${indexLine}`}</span>
            </header>
            <ScrollRegion className="ls-body" label="Lesson narration">
              <ChallengeChips challenge={view.challenge} />
              <NarrationText initials={initialsOf(legendName)} text={view.text} announce={view.announce} />
              {guessing ? <GuessActions canHint={view.canHint} showMeLabel={view.showMeLabel} onHint={() => act({ type: "HINT" })} onShow={() => act({ type: "SHOW" })} /> : null}
              {state.story ? (
                <div className="ls-side">
                  <StoryText story={payload.story} />
                </div>
              ) : null}
              {done && view.doneLine ? (
                <div className="ls-note" data-testid="lesson-done-line">
                  <CheckCircle2 aria-hidden="true" size={16} />
                  <span>{view.doneLine}</span>
                </div>
              ) : null}
              <LessonMoveStrip steps={payload.steps} pl={state.pl} />
            </ScrollRegion>
            <div className="ls-foot ls-side">
              <LessonTransport {...transport} />
              {done ? (
                finishButton("lesson-finish")
              ) : guessing ? (
                <span className="ls-lbl ls-foot__guess" data-testid="lesson-guess-cta">
                  {view.primary.label}
                </span>
              ) : (
                <button type="button" className="ls-btn-p" onClick={primary} data-testid="lesson-primary">
                  {view.primary.label}
                </button>
              )}
            </div>
          </section>
        }
        footer={
          <div className="ls-transport">
            {done ? <div className="ls-transport-done">{finishButton("lesson-finish-phone")}</div> : <LessonTransport {...transport} testId="lesson-transport-phone" />}
          </div>
        }
      />
      <StorySheetPhone open={state.story} title={payload.title} story={payload.story} onClose={() => act({ type: "CLOSE_STORY" })} />
      {writes.savingOffline ? (
        <div className="ls-offline" role="status" data-testid="lesson-saving-offline">
          <div>
            <strong>Lesson finished · saved on this device.</strong>
            <span>We&apos;ll sync it when you&apos;re back online.</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The story sheet, only where the panel cannot show the story (stack mode: phones, iPad portrait). */
function StorySheetPhone({ open, title, story, onClose }: { open: boolean; title: string; story: string; onClose: () => void }) {
  const [stack, setStack] = useState(false);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>("[data-rc-lesson] .rc-stage__in");
    if (!el) return;
    const read = () => setStack(getComputedStyle(el).getPropertyValue("--rc-mode").trim() === "stack");
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <StorySheet open={open && stack} title={title} story={story} onOpenChange={(o) => (o ? undefined : onClose())} />;
}

/** "Challenge 1/3", whose word folds on the narrowest phones (lesson.css), so the lesson's name keeps its room. */
function ChallengeLabel({ label }: { label: string }) {
  const m = /^(\S+\s)(.*)$/.exec(label);
  if (!m) return <>{label}</>;
  return (
    <>
      <span className="ls-topbar__word">{m[1]}</span>
      {m[2]}
    </>
  );
}
