package tech.playchess.replaychess.feature.train

import tech.playchess.replaychess.core.data.model.BankCount
import tech.playchess.replaychess.core.data.model.OpeningLines
import tech.playchess.replaychess.core.data.model.PlanStep
import tech.playchess.replaychess.core.data.model.PlanStepKind
import tech.playchess.replaychess.core.data.model.PlanStepStatus
import tech.playchess.replaychess.core.data.model.PuzzleThemes
import tech.playchess.replaychess.core.data.model.TodayLessons
import tech.playchess.replaychess.core.data.model.TodayPlan
import tech.playchess.replaychess.core.data.model.TodayState
import tech.playchess.replaychess.core.data.model.TrainToday
import tech.playchess.replaychess.core.data.model.WeaknessTeaser
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.generated.RcIcon

/** The words of the hub (`apps/web/components/train/hub/model.ts`). */
internal object HubText {
    fun streak(today: TrainToday): String = if (today.streak.current > 0) "${today.streak.current}-day streak" else "No streak yet"

    /** "12 min today"; between midnight and the start of the new day "12 min · Wednesday’s plan". */
    fun minutes(today: TrainToday): String {
        val label = today.weekdayLabel
        return if (label.endsWith("plan")) "${today.plannedMinutes} min · $label" else "${today.plannedMinutes} min today"
    }

    fun isDone(plan: TodayPlan): Boolean = plan.total > 0 && plan.done >= plan.total

    fun planTitle(plan: TodayPlan): String = if (isDone(plan)) "Done for today" else "Today’s plan"

    fun tag(step: PlanStep, index: Int): Pair<String, RcTone> = when (step.status) {
        PlanStepStatus.Due -> "Due now" to RcTone.Warn
        PlanStepStatus.Done -> "Done" to RcTone.Good
        PlanStepStatus.Next -> "Step ${index + 1}" to RcTone.Neutral
    }

    fun icon(kind: PlanStepKind): RcIcon = when (kind) {
        PlanStepKind.Bank -> RcIcon.MistakeBank
        PlanStepKind.Puzzles -> RcIcon.Puzzles
        PlanStepKind.Lesson, PlanStepKind.Review -> RcIcon.TabLearn
        PlanStepKind.Import -> RcIcon.Download
        PlanStepKind.Unknown -> RcIcon.Forward
    }

    /** "Step 1 of 2, due now: Review 3 due mistakes, Mistake Bank, about 2 minutes" */
    fun spoken(step: PlanStep, index: Int, count: Int): String {
        val state = when (step.status) {
            PlanStepStatus.Due -> "due now"
            PlanStepStatus.Done -> "done"
            PlanStepStatus.Next -> "up next"
        }
        val parts = step.subtitle.split(" · ").filter { it.isNotBlank() && !it.startsWith("~") }
        val time = "about ${step.estMin} ${TrainText.plural(step.estMin, "minute")}"
        return "Step ${index + 1} of $count, $state: ${(listOf(step.title) + parts + time).joinToString(", ")}"
    }

    /** Under the plan when nothing is due. */
    fun waiting(today: TrainToday): String? {
        if (today.state != TodayState.NothingDue) return null
        today.due.waitingLine?.let { return it }
        val next = today.nextBatch ?: return null
        val what = if (next.count == 1) "Next 1 review arrives" else "Next ${next.count} reviews arrive"
        return "$what ${next.whenLabel ?: "at ${next.atLabel}"}."
    }

    // All training

    fun bank(bank: BankCount): String =
        if (bank.total == 0) "Mistakes from your games land here"
        else "${bank.due} due · ${bank.total} ${TrainText.plural(bank.total, "position")} from your games"

    fun puzzles(puzzles: PuzzleThemes): String =
        if (puzzles.themes.isEmpty()) "Pick a theme and start"
        else puzzles.themes.take(3).joinToString(" · ") { "${it.label} ${it.pct?.let { pct -> "$pct%" } ?: "New"}" }

    fun weakness(weakness: WeaknessTeaser?): String =
        weakness?.let { "${it.label} · ${it.inBank} in your bank" } ?: "What costs you points"

    fun lessons(rows: List<TodayLessons>): String = rows.joinToString(" · ") { "${it.legendShort} ${it.done} of ${it.total}" }

    fun openings(lines: OpeningLines): String = when {
        lines.due > 0 -> "${lines.due} due"
        lines.nextDueLabel != null -> "Next due ${lines.nextDueLabel}"
        else -> "${lines.total} ${TrainText.plural(lines.total, "line")} saved"
    }
}
