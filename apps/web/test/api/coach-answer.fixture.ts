/** One stored question and answer of a member's general conversation, for the report tests (docs/native R16). */
import type { PrismaClient } from "@repo/db";

export async function makeCoachAnswer(db: PrismaClient, userId: bigint, subjectKey: string, sentences: readonly string[]) {
  const thread = await db.coachThread.create({ data: { userId, kind: "GENERAL", subjectKey }, select: { id: true } });
  const question = await db.coachMessage.create({
    data: { threadId: thread.id, userId, role: "USER", kind: "TYPED", text: "Why was this wrong?" },
    select: { id: true, referenceId: true },
  });
  const answer = await db.coachMessage.create({
    data: {
      threadId: thread.id,
      userId,
      role: "COACH",
      kind: "TYPED",
      verified: true,
      questionId: question.id,
      sentences: { v: 1, items: sentences.map((t) => ({ t, v: true })) },
    },
    select: { referenceId: true },
  });
  return { answerRef: answer.referenceId, questionRef: question.referenceId };
}
