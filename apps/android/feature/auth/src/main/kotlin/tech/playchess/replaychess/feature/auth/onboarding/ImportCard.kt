package tech.playchess.replaychess.feature.auth.onboarding

import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.FirstReview
import tech.playchess.replaychess.core.data.model.ImportErrorCode
import tech.playchess.replaychess.core.data.model.ImportOverview
import tech.playchess.replaychess.core.data.model.ImportPhase
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.ImportStatus
import java.util.Locale
import kotlin.math.roundToInt

/**
 * What the import card says (`apps/web/lib/onboarding/import-card.ts`).
 *
 * @property count "212 / 480"
 * @property retry the import that "Retry Import" starts again
 */
internal data class ImportCard(
    val title: String,
    val hint: String,
    val count: String? = null,
    val isBad: Boolean = false,
    val bar: Bar? = null,
    val retry: String? = null,
) {
    enum class Place { Activating, Done }

    sealed interface Bar {
        /** Something is going on: a line that has no length yet. */
        data object Open : Bar

        data class Share(val part: Float) : Bar
    }

    companion object {
        private const val TITLE = "Importing Games"

        fun of(
            status: ImportOverview?,
            linked: List<AccountProvider>,
            isMember: Boolean,
            isTrial: Boolean,
            place: Place,
            secondsLeft: Double? = null,
        ): ImportCard {
            val run = status?.runs?.firstOrNull { it.status != ImportStatus.Cancelled && it.status != ImportStatus.Unknown }
            val tail = if (place == Place.Activating) "Runs in the background either way." else "We’ll show your first review on Home."
            val waiting = (if (isTrial) "your trial" else "your membership").let { what ->
                if (place == Place.Activating) {
                    "Waiting for $what to start. Runs in the background either way."
                } else {
                    "Starts as soon as $what is confirmed."
                }
            }
            return when {
                run != null -> when (run.status) {
                    ImportStatus.Queued -> queued(run, tail)
                    ImportStatus.Running -> running(run, tail, secondsLeft.takeIf { place == Place.Done })
                    ImportStatus.Done -> ImportCard(
                        "Imported",
                        if (run.imported == 0) {
                            "Nothing to import yet. Your first game here starts your Mistake Bank."
                        } else {
                            firstReview(status.firstReview)
                        },
                        count = games(run.imported),
                    )
                    ImportStatus.Failed -> failed(run, isMember)
                    else -> ImportCard(TITLE, waiting)
                }
                linked.isEmpty() -> ImportCard("Your Games", "Link Chess.com or Lichess any time in Settings · Connected accounts.")
                isMember -> ImportCard(TITLE, "Starting the import. $tail", bar = Bar.Open)
                else -> ImportCard(TITLE, waiting)
            }
        }

        private fun queued(run: ImportRun, tail: String) = ImportCard(
            TITLE,
            if (run.error?.code == ImportErrorCode.RateLimited) {
                "${run.provider.siteName} asked us to slow down; the import carries on by itself. $tail"
            } else {
                "Starting the import. $tail"
            },
            count = run.total?.takeIf { run.imported > 0 }?.let { "${number(run.imported)} / ${number(it)}" },
            bar = Bar.Open,
        )

        private fun running(run: ImportRun, tail: String, secondsLeft: Double?): ImportCard {
            val total = run.total
            if (run.phase != ImportPhase.Saving || total == null || total <= 0) {
                return ImportCard(TITLE, tail, count = if (run.seen > 0) "${number(run.seen)} found" else null, bar = Bar.Open)
            }
            val saved = run.imported.coerceAtMost(total)
            val hint = if (secondsLeft == null) tail else "${time(secondsLeft)} left. $tail"
            return ImportCard(TITLE, hint, count = "${number(saved)} / ${number(total)}", bar = Bar.Share(saved.toFloat() / total))
        }

        private fun failed(run: ImportRun, isMember: Boolean): ImportCard {
            val site = run.provider.siteName
            val total = run.total ?: 0
            val title = if (total > 0) {
                "Import Stopped at ${number(run.imported)} of ${number(total)}"
            } else {
                "Import Stopped at ${games(run.imported)}"
            }
            return when (run.error?.code) {
                ImportErrorCode.NotFound ->
                    ImportCard(title, "$site can’t find this account any more. Check it in Settings · Connected accounts.", isBad = true)
                ImportErrorCode.Closed ->
                    ImportCard(title, "$site says this account is closed. Check it in Settings · Connected accounts.", isBad = true)
                else -> ImportCard(
                    title,
                    if (isMember) {
                        "$site stopped answering. We’ll retry in the background, or you can now."
                    } else {
                        "$site stopped answering. We’ll retry in the background."
                    },
                    isBad = true,
                    retry = run.ref.takeIf { isMember },
                )
            }
        }

        private fun firstReview(review: FirstReview?): String {
            if (review == null || review.analysisStatus != AnalysisStatus.Done) return "Your first review is being prepared."
            return when (val count = review.momentsCount) {
                null -> "Your first review is ready. It’s first on Home."
                0 -> "Your last game was clean. Nice."
                1 -> "The coach found 1 moment in your last game. It’s first on Home."
                else -> "The coach found $count moments in your last game. They’re first on Home."
            }
        }

        private fun number(count: Int) = String.format(Locale.US, "%,d", count)

        private fun games(count: Int) = "${number(count)} ${if (count == 1) "game" else "games"}"

        fun time(seconds: Double): String = when {
            seconds < 60 -> "Less than a minute"
            seconds < 90 -> "About a minute"
            else -> "About ${(seconds / 60).roundToInt()} minutes"
        }

        /** True while nothing about the import will change any more. */
        fun isSettled(status: ImportOverview): Boolean {
            val run = status.runs.firstOrNull() ?: return false
            return when (run.status) {
                ImportStatus.Failed -> true
                ImportStatus.Done -> run.imported == 0 || status.firstReview?.analysisStatus == AnalysisStatus.Done
                else -> false
            }
        }
    }
}
