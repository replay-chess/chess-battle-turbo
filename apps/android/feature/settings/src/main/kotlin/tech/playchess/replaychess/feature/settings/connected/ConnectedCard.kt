package tech.playchess.replaychess.feature.settings.connected

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AccountRatings
import tech.playchess.replaychess.core.data.model.AccountStatus
import tech.playchess.replaychess.core.data.model.ImportErrorCode
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.ImportStatus
import tech.playchess.replaychess.core.data.model.LinkedAccount
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.feature.settings.ui.Words
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a card of Connected Accounts says (`11` section 6, `apps/web/components/accounts/model.ts` and `copy.ts`). */
@Immutable
internal data class ConnectedCard(
    val phase: Phase,
    /** "BLITZ 1032 · RAPID 1184" */
    val ratings: String?,
    val line: String,
    val progress: Progress?,
    val notice: String?,
) {
    enum class Phase(val tag: String, val tone: RcTone) {
        Linked("Linked", RcTone.Good),
        Syncing("Syncing", RcTone.Warn),
        Failed("Sync failed", RcTone.Bad),

        /** The site asked us to wait. */
        Limited("Paused", RcTone.Warn),

        /** The last import left games out. */
        Skipped("Linked", RcTone.Warn),
        Closed("Closed", RcTone.Bad),
        Gone("Sync failed", RcTone.Bad),
        Waiting("Waiting", RcTone.Warn),
    }

    /** [share] null: nobody knows yet how many games there are. */
    data class Progress(val label: String, val share: Float?)

    val offersSync: Boolean get() = phase != Phase.Waiting && phase != Phase.Closed && phase != Phase.Gone
    val canSync: Boolean get() = offersSync && phase != Phase.Syncing && phase != Phase.Limited

    companion object {
        /**
         * @param isStarting a sync was asked for and its run is in no answer yet
         * @param isNew linked while this screen was open
         * @param hasTrial the person can still start one
         */
        fun of(
            account: LinkedAccount,
            now: Long,
            isStarting: Boolean = false,
            isNew: Boolean = false,
            hasTrial: Boolean = true,
        ): ConnectedCard {
            val phase = phaseOf(account, now, isStarting)
            return ConnectedCard(
                phase, ratings(account.ratings), line(account, phase, now, isNew),
                if (phase == Phase.Syncing) progress(account) else null, notice(account, phase, now, hasTrial),
            )
        }

        private fun phaseOf(account: LinkedAccount, now: Long, isStarting: Boolean): Phase {
            val run = account.run
            return when {
                account.status == AccountStatus.WaitingForMembership -> Phase.Waiting
                account.status == AccountStatus.Error -> when (account.lastError?.code) {
                    ImportErrorCode.Closed -> Phase.Closed
                    ImportErrorCode.NotFound -> Phase.Gone
                    else -> Phase.Failed
                }
                account.status == AccountStatus.RateLimited && millis(account.nextAllowedSyncAt).let { it == null || it > now } -> Phase.Limited
                account.status == AccountStatus.Syncing || account.status == AccountStatus.Queued -> Phase.Syncing
                isStarting || run?.isActive == true -> Phase.Syncing
                // What a run left out is told for a day.
                run != null && run.status == ImportStatus.Done && run.skipped > 0 &&
                    millis(run.finishedAt).let { it != null && now - it < DAY } -> Phase.Skipped
                else -> Phase.Linked
            }
        }

        private fun line(account: LinkedAccount, phase: Phase, now: Long, isNew: Boolean): String {
            val count = "${Words.count(account.importedCount, "game")} imported"
            return when (phase) {
                Phase.Syncing -> "Importing your latest games…"
                Phase.Failed -> millis(account.lastError?.at ?: account.lastSyncAt)?.let { "Last sync failed ${ago(it, now)}" } ?: "Last sync failed"
                Phase.Waiting -> "Not synced yet"
                else -> {
                    val synced = millis(account.lastSyncOkAt)
                    when {
                        isNew -> "Linked just now · $count"
                        synced != null -> "Last sync ${ago(synced, now)} · $count"
                        account.importedCount > 0 -> "Not synced yet · $count"
                        else -> "Not synced yet"
                    }
                }
            }
        }

        private fun progress(account: LinkedAccount): Progress {
            val run = account.run?.takeIf { it.isActive }
            val total = run?.total
            return Progress(
                "Importing ${Words.number(run?.imported ?: 0)} / ${total?.let(Words::number) ?: "…"}",
                total?.let { if (it > 0) (run.imported.toFloat() / it).coerceAtMost(1f) else 0f },
            )
        }

        fun waiting(hasTrial: Boolean): String = "Importing starts when your ${if (hasTrial) "trial" else "membership"} begins."

        private fun notice(account: LinkedAccount, phase: Phase, now: Long, hasTrial: Boolean): String? {
            val site = account.provider.title
            val safe = "Your ${Words.number(account.importedCount)} imported ${if (account.importedCount == 1) "game is" else "games are"} safe"
            return when (phase) {
                Phase.Linked, Phase.Syncing, Phase.Limited -> null
                Phase.Failed -> "$site didn’t respond. $safe" +
                    (millis(account.lastSyncOkAt)?.let { "; the last good sync was ${ago(it, now)}." } ?: ".")
                Phase.Skipped -> account.run?.let(::skipped)
                Phase.Closed -> "This $site account was closed, so new games can’t be imported. $safe."
                Phase.Gone -> "We couldn’t find ${account.username} on $site. If you renamed your account, link it again."
                Phase.Waiting -> waiting(hasTrial)
            }
        }

        fun skipped(run: ImportRun): String {
            val older = (run.seen - run.imported - run.skipped).coerceAtLeast(0)
            val text = "We imported ${Words.number(run.imported)} of ${Words.number(run.seen)} games. " +
                "${Words.number(run.skipped)} ${if (run.skipped == 1) "was" else "were"} skipped: variants, unrated or unfinished games."
            return if (older == 0) text else "$text ${Words.number(older)} older ${if (older == 1) "game is" else "games are"} past the import limit."
        }

        /** The two kinds of games with the most games, always in the same order. */
        fun ratings(ratings: AccountRatings): String? {
            val played = listOf(
                "BULLET" to ratings.bullet, "BLITZ" to ratings.blitz, "RAPID" to ratings.rapid,
                "CLASSICAL" to ratings.classical, "DAILY" to ratings.daily,
            ).mapNotNull { (name, rating) -> rating?.let { name to it } }
            val top = played.sortedByDescending { it.second.games }.take(2)
            return played.filter { it in top }.joinToString(" · ") { (name, rating) -> "$name ${rating.rating}" }.ifEmpty { null }
        }

        /** "just now", "2 hours ago", "yesterday", "on Oct 3" */
        fun ago(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
            val minutes = (now - at).coerceAtLeast(0) / 60_000
            val hours = minutes / 60
            val days = hours / 24
            return when {
                minutes < 1 -> "just now"
                minutes < 60 -> "${Words.count(minutes.toInt(), "minute")} ago"
                hours < 24 -> "${Words.count(hours.toInt(), "hour")} ago"
                days == 1L -> "yesterday"
                days < 30 -> "$days days ago"
                else -> "on ${DateTimeFormatter.ofPattern("MMM d", Locale.US).format(Instant.ofEpochMilli(at).atZone(zone))}"
            }
        }

        fun millis(iso: String?): Long? = Words.instant(iso)?.toEpochMilli()

        private const val DAY = 86_400_000L
    }
}

internal val AccountProvider.title: String
    get() = when (this) {
        AccountProvider.ChessCom -> "Chess.com"
        AccountProvider.Lichess -> "Lichess"
        AccountProvider.Unknown -> "Chess site"
    }

internal val ImportRun.isActive: Boolean get() = status == ImportStatus.Queued || status == ImportStatus.Running

/** A name on Chess.com as people type it. */
internal object ChessComName {
    private val shape = Regex("[A-Za-z0-9_-]{3,25}")

    fun isValid(name: String): Boolean = shape.matches(name)

    /** The name inside a pasted profile link, or the text itself. */
    fun of(typed: String): String {
        val text = typed.trim()
        val last = if ("chess.com/" in text) text.substringBefore('?').trimEnd('/').substringAfterLast('/') else text
        return last.removePrefix("@")
    }
}
