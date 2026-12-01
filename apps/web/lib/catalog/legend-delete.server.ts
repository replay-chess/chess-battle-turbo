// The legacy admin legend delete (`DELETE /api/legends/[id]`) and the lessons that reference a legend (M8:
// `lessons_legendId_fkey … ON DELETE RESTRICT`). A legend with lessons is not deleted: the admin gets a 409 telling
// them to unpublish or move its lessons first, never the 500 the foreign-key error would otherwise become. The count
// runs first; a lesson created between the count and the delete still lands on the 409 through the FK error (P2003).
import "server-only";
import type { PrismaClient } from "@repo/db";

export type LegendDeleteResult = { deleted: true } | { deleted: false; lessons: number };

type Db = Pick<PrismaClient, "lesson" | "legend">;

function isForeignKeyViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2003";
}

export async function deleteLegendUnlessLessons(db: Db, legendId: bigint): Promise<LegendDeleteResult> {
  const lessons = await db.lesson.count({ where: { legendId } });
  if (lessons > 0) return { deleted: false, lessons };
  try {
    await db.legend.delete({ where: { id: legendId } });
    return { deleted: true };
  } catch (e) {
    if (!isForeignKeyViolation(e)) throw e;
    return { deleted: false, lessons: Math.max(1, await db.lesson.count({ where: { legendId } })) };
  }
}

/** The 409 message the admin sees. */
export function legendHasLessonsMessage(lessons: number): string {
  return `This legend has ${lessons} lesson${lessons === 1 ? "" : "s"}. Unpublish or move ${lessons === 1 ? "it" : "them"} to another legend first.`;
}
