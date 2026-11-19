// /review/[ref]/coach while the RSC streams (phase-07 plan §4.2.3 `loading`, §5.2): the board column and aside
// skeletons with a disabled composer, in the coach's own one-viewport layout (no layout shift when the screen arrives).
import { CoachSkeleton } from "@/features/coach/CoachScreen";

export default function CoachLoading() {
  return <CoachSkeleton />;
}
