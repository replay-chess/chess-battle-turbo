"use client";

/**
 * OpeningLinesRunner (phase-08 plan §4 S15, §8.8 "OPENINGS session", D8-10): P5's runner for a session of opening lines
 * (`kind: "openings"`, or a practice copy of one). The runner page dispatches here when every item is an OPENING_LINE
 * (runner-page.server.tsx); the bank and puzzle runner is untouched.
 *
 * Same contract as P5's TrainerRunner: the payload seeds `qk.train.session(ref)`; a reload resumes (`?s=`); each grade
 * goes to the IndexedDB outbox first (W1, `enqueueAttempt` → the attempts scheduler), then the runner advances; an Again
 * on pass 1 queues the pass-2 copy (as the server does); at the end the outbox flushes (≤ 3 s), W4 ends the session and
 * the summary opens. Telemetry: `train_session_started {kind: "openings"}`, `train_item_shown`, `train_item_graded`,
 * `train_session_completed` / `train_session_abandoned` (P5's events); the drill sends `opening_drill_started`
 * (`surface: "runner"`). Keys: 1–4 grade, Enter the suggested grade (Next when done), as in P5's trainer.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { SessionPayload, SessionSource, SessionSummary, TrainItem } from "@repo/contracts/http/train";
import type { GradeKey } from "@repo/chess-training/grade";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { notify } from "@/components/ui/toast";
import { createdSessionSource } from "@/features/train/created-sessions";
import { setResumeUrl } from "@/features/train/resume-url";
import { newAttemptId, backInLabel } from "@/features/train/useGrade";
import { useTrainerKeys } from "@/features/train/useTrainerKeys";
import { intervalDays, isOverridden, trackTrain } from "@/lib/analytics/train-events";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { qk } from "@/lib/api/keys";
import { trainSessionPath } from "@/lib/api/queries/train";
import { getAttemptsScheduler, installAttemptsSync } from "@/lib/offline/attempts-sync";
import { markStaleEverywhere } from "@/lib/offline/crossTab";
import { enqueueAttempt, pendingAttempts, subscribeOutbox } from "@/lib/offline/outbox";
import { saveSessionSnapshot } from "@/lib/offline/snapshots";
import { registerPageShortcuts, TRAINER_SHORTCUTS } from "@/lib/shell/shortcuts";
import { DoneBlock, doneLine } from "./DoneBlock";
import { EmptySession } from "./EmptySession";
import { OpeningLineItem } from "./OpeningLineItem";
import { itemsAfterGrade, lineAttempt, lineProgress, lineResumeIndex, suggestedLineGrade, type LineRun } from "./opening-line";
import { SUMMARY_FLUSH_WAIT_MS } from "./TrainerRunner";

export type OpeningLinesRunnerProps = {
  payload: SessionPayload;
  userRef: string;
  source: SessionSource;
  created?: boolean;
};

type Graded = { itemId: string; grade: GradeKey; suggested: GradeKey; firstTry: boolean; solved: boolean };

const RUNNER_PATH = "/train/bank/session";

export function OpeningLinesRunner({ payload, userRef, source, created = false }: OpeningLinesRunnerProps) {
  const qc = useQueryClient();
  const router = useRouter();
  const [items, setItems] = useState<TrainItem[]>(() => payload.items.filter((it) => it.kind === "opening_line" && it.opening));
  const [index, setIndex] = useState(() => Math.min(payload.resumeIndex, payload.items.length));
  const [run, setRun] = useState<LineRun | null>(null);
  const [graded, setGraded] = useState<Graded[]>([]);
  const [pending, setPending] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const startIndex = useRef(index);
  const startedAt = useRef(Date.now());
  const busy = useRef(false);
  const done = index >= items.length;
  const item = done ? null : items[index]!;

  // ── seed the cache, the resume URL, the outbox merge (grades not flushed yet: resume past them) ──
  useEffect(() => {
    qc.setQueryData(qk.train.session(payload.ref), payload);
    void saveSessionSnapshot(userRef, payload);
    if (!new URLSearchParams(window.location.search).has("s")) setResumeUrl(`${RUNNER_PATH}?s=${encodeURIComponent(payload.ref)}`);
    let live = true;
    void pendingAttempts(userRef).then((entries) => {
      if (!live) return;
      const queued = entries.map((e) => e.attempt);
      const resume = lineResumeIndex(payload, queued);
      if (resume > startIndex.current) {
        startIndex.current = resume;
        setIndex(resume);
      }
      setPending(queued.filter((a) => a.sessionRef === payload.ref).length);
    });
    return () => {
      live = false;
    };
  }, [qc, payload, userRef]);

  // ── the outbox: tab-wide reactions and this session's pending count ──
  useEffect(() => {
    const uninstall = installAttemptsSync(userRef, qc);
    const off = subscribeOutbox(userRef, (e) => {
      if (e.type === "change" || e.type === "flushed" || e.type === "result") {
        void pendingAttempts(userRef).then((entries) => setPending(entries.filter((x) => x.attempt.sessionRef === payload.ref).length));
      }
    });
    return () => {
      off();
      uninstall();
    };
  }, [userRef, qc, payload.ref]);

  useEffect(() => registerPageShortcuts("trainer", TRAINER_SHORTCUTS), []);

  // ── telemetry ──
  const startedSent = useRef(false);
  useEffect(() => {
    if (startedSent.current) return;
    startedSent.current = true;
    const local = createdSessionSource(payload.ref);
    trackTrain("train_session_started", {
      kind: payload.kind,
      source: local ?? source,
      theme: payload.theme?.key ?? null,
      size: Math.min(40, payload.items.length),
      items: Math.min(40, payload.items.length),
      counts_toward_cap: payload.countsTowardCap,
      resumed: payload.resumeIndex > 0 || !(created || local !== null),
      widened: false,
    });
  }, [payload, source, created]);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!item || shown.current === `${item.itemId}:${index}`) return;
    shown.current = `${item.itemId}:${index}`;
    trackTrain("train_item_shown", { kind: item.kind, theme: item.theme.key, rating: null, pass: item.pass, index: Math.min(1000, index) });
  }, [item, index]);
  const doneSent = useRef(false);
  const latest = useRef({ items, graded });
  useEffect(() => {
    latest.current = { items, graded };
  });
  const stats = () => {
    const { items, graded } = latest.current;
    const ids = new Set(items.map((it) => it.itemId.replace(/b$/, "")));
    const solved = new Set(graded.filter((g) => g.solved).map((g) => g.itemId.replace(/b$/, ""))).size;
    return { solved: Math.min(40, solved), total: Math.min(40, ids.size), perfect: ids.size >= 3 && graded.length > 0 && graded.every((g) => g.firstTry), duration_s: Math.min(86_400, Math.round((Date.now() - startedAt.current) / 1000)) };
  };
  useEffect(() => {
    if (!done || doneSent.current || items.length === 0) return;
    doneSent.current = true;
    trackTrain("train_session_completed", { kind: payload.kind, ...stats() });
  });

  // ── a grade: durable enqueue, then advance ──
  const grade = async (g: GradeKey, r: LineRun) => {
    if (busy.current || !item) return;
    busy.current = true;
    try {
      const attempt = lineAttempt(item, r, g, payload.ref, new Date(), newAttemptId());
      const waiting = await enqueueAttempt(userRef, attempt);
      getAttemptsScheduler(userRef).noteEnqueued(waiting);
      const preview = item.preview?.[g] ?? null;
      if (preview) notify.info(backInLabel(preview.label), { id: "train-interval" });
      const suggested = suggestedLineGrade(r);
      trackTrain("train_item_graded", {
        grade: g,
        suggested,
        overridden: isOverridden(g, suggested),
        first_try: attempt.firstTry,
        hints: Math.min(2, r.hintsUsed),
        wrongs: Math.min(10, r.mistakes),
        time_ms: attempt.timeMs,
        interval_days: intervalDays(preview?.days ?? 0),
        kind: item.kind,
        pass: item.pass,
        offline: typeof navigator !== "undefined" && navigator.onLine === false,
      });
      setGraded((list) => [...list, { itemId: item.itemId, grade: g, suggested, firstTry: attempt.firstTry, solved: attempt.solved }]);
      setItems((list) => itemsAfterGrade(list, index, g).items);
      setRun(null);
      setIndex((i) => i + 1);
      markStaleEverywhere(qc, [qk.train.today(), qk.home()]);
    } finally {
      busy.current = false;
    }
  };

  const leave = async (reason: "done" | "user") => {
    setLeaving(true);
    const count = startIndex.current + graded.length;
    const flush = getAttemptsScheduler(userRef).flush();
    await Promise.race([flush, new Promise((r) => setTimeout(r, SUMMARY_FLUSH_WAIT_MS))]);
    try {
      const { data } = await api(trainSessionPath(endpoints.trainSessionEnd, payload.ref), { method: "POST", body: { reason } });
      qc.setQueryData<SessionSummary>(qk.train.summary(payload.ref), data as SessionSummary);
    } catch {
      // The summary page shows what the server holds and refetches while "Saving…".
    }
    markStaleEverywhere(qc, [qk.train.all(), qk.home(), qk.badges()]);
    if (count === 0 && reason === "user") router.push("/train");
    else router.push(`/train/session/${encodeURIComponent(payload.ref)}/summary?n=${count}`);
  };

  // An abandoned session (the member left mid-way).
  const kind = payload.kind;
  useEffect(
    () => () => {
      if (doneSent.current) return;
      const { items, graded } = latest.current;
      const ids = new Set(items.map((it) => it.itemId.replace(/b$/, "")));
      const solved = new Set(graded.filter((g) => g.solved).map((g) => g.itemId.replace(/b$/, ""))).size;
      trackTrain("train_session_abandoned", { kind, solved: Math.min(40, solved), total: Math.min(40, ids.size), perfect: false, duration_s: Math.min(86_400, Math.round((Date.now() - startedAt.current) / 1000)) });
    },
    [kind],
  );

  useTrainerKeys({
    "grade-1": () => gradeKey("again"),
    "grade-2": () => gradeKey("hard"),
    "grade-3": () => gradeKey("good"),
    "grade-4": () => gradeKey("easy"),
    primary: () => {
      if (done) {
        void leave("done");
        return true;
      }
      if (!run) return false;
      void grade(suggestedLineGrade(run), run);
      return true;
    },
  });
  function gradeKey(g: GradeKey): boolean {
    if (!run) return false;
    void grade(g, run);
    return true;
  }

  if (payload.empty || items.length === 0) return <EmptySession reason={payload.empty ?? "caughtup"} mode="puzzles" demo={false} />;

  const title = `${payload.header.title} · ${Math.min(done ? items.length : index + 1, items.length)} of ${items.length}`;
  return (
    <>
      <TopBarTitle>
        <span className="tr-topbar">
          <span className="tr-lbl tr-topbar__t" data-testid="trainer-topbar-title">
            {title}
          </span>
        </span>
      </TopBarTitle>
      <div data-rc-trainer="" data-mode="openings" style={{ display: "contents" }} data-testid="trainer" data-done={done ? "" : undefined}>
        {item ? (
          <OpeningLineItem key={`${item.itemId}:${index}`} item={item} progress={lineProgress(index, items.length, false)} onGrade={(g, r) => void grade(g, r)} onRun={setRun} />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md">
              <DoneBlock
                line={doneLine(startIndex.current + graded.length, items.length, false)}
                saving={pending > 0}
                leaving={leaving}
                onSummary={() => void leave("done")}
                onAgain={() => undefined}
                canAgain={false}
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
