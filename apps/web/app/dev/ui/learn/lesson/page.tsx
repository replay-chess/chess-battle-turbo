import type { Metadata } from "next";
import Link from "next/link";
import { AppShellView } from "@/components/shell/AppShellView";
import { getLessonPayload } from "@/lib/data/catalog/lessons";
import { GalleryFrame } from "../../_components/Specimen";
import { stageUser } from "../../stage/demo-data";
import { LESSON_DEMO_STATES, lessonDemoProgress, type LessonDemoState } from "../learn-demo";
import { LessonPlayer } from "@/features/learn/lesson/LessonPlayer";

export const metadata: Metadata = { title: "Legend Lesson Demo", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";


type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * `/dev/ui/learn/lesson` (phase-08 plan §12.3 demo routes; S7 `V3LessonPlayer`, `V3LessonGuess` and the device lesson
 * boards): the real lesson player over a real published lesson (the payload J7 built and LRN reads from Postgres),
 * signed out, so the device × zoom suite can draw S7 on every project without a member session. The progress the
 * page would read from `lesson_progress` is the only thing set here. Nothing is written: a demo view is never a
 * start (the player writes only after Play / a move); once a run starts here its LRN-2 write answers 401 and the page
 * goes to sign-in, as an expired session would. Layout states only: keyboard and progress runs use a real member. Fails closed outside dev/test.
 *   state=narrating   a first visit (no progress): the intro, Play
 *         guess       resumed one ply before the first checkpoint: "Your move" at the checkpoint
 *         resume      resumed at ply 22 (the owner script's "leave at move 12")
 *   slug=<lesson>     default morphy-opera-game
 */
export default async function LessonDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const raw = one(p.state);
  if (!raw) return <StateIndex />;
  const state: LessonDemoState = (LESSON_DEMO_STATES as readonly string[]).includes(raw) ? (raw as LessonDemoState) : "narrating";
  const slug = one(p.slug) ?? "morphy-opera-game";
  const payload = await getLessonPayload(slug);
  if (!payload) {
    return (
      <GalleryFrame title="Legend Lesson Demo">
        <p data-testid="learn-demo-missing">No published lesson {slug}: build and publish it with scripts/lessons/build.ts (db.sh seed).</p>
      </GalleryFrame>
    );
  }
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo hideTabBar backTo="train">
      <div style={{ display: "contents" }} data-testid="learn-demo" data-demo-state={state}>
        <LessonPlayer
          key={`${slug}-${state}`}
          payload={payload}
          progress={lessonDemoProgress(state, payload)}
          from={null}
          userRef="demo-knight-owl"
          runId={`demo-${state}`}
        />
      </div>
    </AppShellView>
  );
}

function StateIndex() {
  return (
    <GalleryFrame title="Legend Lesson Demo">
      <p className="mb-4 text-body text-cb-text-soft">The lesson player (phase-08 plan S7) over the published Opera Game lesson.</p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1" data-testid="learn-lesson-demo-index">
        {LESSON_DEMO_STATES.map((s) => (
          <li key={s}>
            <Link className="font-mono text-label underline" href={`/dev/ui/learn/lesson?state=${s}`} prefetch={false}>
              {s}
            </Link>
          </li>
        ))}
      </ul>
    </GalleryFrame>
  );
}
