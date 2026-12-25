package tech.playchess.replaychess.feature.auth.onboarding

import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AccountRatings
import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.OnboardingStep
import kotlin.math.roundToInt

/** The rules of the set-up without any screen: `apps/web/lib/onboarding` and docs/native/analysis/11, section 3. */
internal object OnboardingRules {
    /** The first step for this person. Members have nothing left to do on the plan step. */
    fun start(me: MeData): OnboardingStep {
        val stored = OnboardingStep.entries.firstOrNull { it.key == me.onboarding?.step } ?: OnboardingStep.Welcome
        val linked = me.accounts
        val isAtPlan = stored in setOf(OnboardingStep.Plan, OnboardingStep.Activating, OnboardingStep.Done)
        if (me.entitlement.entitled && isAtPlan) return OnboardingStep.Done
        return when (stored) {
            OnboardingStep.Welcome, OnboardingStep.Level, OnboardingStep.Goals -> stored
            OnboardingStep.Link -> if (linked.isEmpty()) OnboardingStep.Link else OnboardingStep.Level
            OnboardingStep.Confirm -> when {
                linked.any { it.provider == AccountProvider.Lichess } -> OnboardingStep.Confirm
                linked.isEmpty() -> OnboardingStep.Link
                else -> OnboardingStep.Level
            }
            // A purchase that is still on its way comes in through the store, wherever the person is by then.
            OnboardingStep.Plan, OnboardingStep.Activating, OnboardingStep.Done -> OnboardingStep.Plan
        }
    }

    /** What "Welcome" calls the person: a linked name, the first name, or the first part of the address. */
    fun displayName(me: MeData): String {
        val first = me.user.name.takeUnless { it == "Anonymous User" }?.split(SPACES)?.firstOrNull { it.isNotEmpty() }
        val address = me.user.email.substringBefore('@').substringBefore('+')
        return listOf(me.accounts.firstOrNull()?.username, first, address)
            .map { name -> name.orEmpty().filterNot { it.isISOControl() || it == '<' || it == '>' }.trim().take(LONGEST_NAME) }
            .firstOrNull { it.isNotEmpty() } ?: "there"
    }

    /** The Chess.com name as it was meant: without spaces around it and without a leading "@". Null when it cannot be one. */
    fun username(typed: String): String? = typed.trim().removePrefix("@").takeIf(CHESS_COM_NAME::matches)

    private const val LONGEST_NAME = 40
    private val SPACES = Regex("\\s+")
    private val CHESS_COM_NAME = Regex("[A-Za-z0-9_-]{3,25}")
}

/** "Step 2 of 4 · Level" */
internal val OnboardingStep.label: String
    get() = when (this) {
        OnboardingStep.Welcome -> "Welcome"
        OnboardingStep.Link, OnboardingStep.Confirm -> "Step 1 of 4 · Accounts"
        OnboardingStep.Level -> "Step 2 of 4 · Level"
        OnboardingStep.Goals -> "Step 3 of 4 · Goals"
        OnboardingStep.Plan, OnboardingStep.Activating -> "Step 4 of 4 · Plan"
        OnboardingStep.Done -> "All set"
    }

/** How many of the four parts are full. */
internal val OnboardingStep.part: Int
    get() = when (this) {
        OnboardingStep.Welcome -> 0
        OnboardingStep.Link, OnboardingStep.Confirm -> 1
        OnboardingStep.Level -> 2
        OnboardingStep.Goals -> 3
        OnboardingStep.Plan, OnboardingStep.Activating, OnboardingStep.Done -> 4
    }

// Level

/** [key]: the value on the wire. [midpoint]: the rating of somebody who picked the level by hand. */
internal enum class RatingBand(val key: String, val title: String, val midpoint: Int, val samplePuzzle: String?) {
    // The puzzles are those of `apps/web/lib/onboarding/sample-puzzles.ts`. None for somebody who is new.
    NewToChess("new_to_chess", "New to chess", 400, null),
    Under800("under_800", "Under 800", 700, "1r3rk1/pb3pp1/3b3p/2p5/3P2n1/3Q1N2/6PP/R3R1NK b - - 0 26"),
    From800("r800_1200", "800–1200", 1000, "r3k2r/1p3p2/1np2pb1/p2p3p/3P1b1P/2NBP1P1/PP1K1P2/R6R w kq - 0 16"),
    From1200("r1200_1600", "1200–1600", 1400, "8/6R1/6p1/8/5Pk1/1P4Pp/1r5P/6K1 b - - 4 31"),
    From1600("r1600_2000", "1600–2000", 1800, "4r1k1/1pp3p1/1p3p1p/1P2p3/2PnR2N/3P4/r4PPP/4R1K1 w - - 0 21"),
    From2000("r2000_plus", "2000+", 2100, "r1b1qr1k/pp2b1p1/4Qn1p/4Np2/2BPnB2/4P3/PP3PPP/R4RK1 w - - 2 16"),
    ;

    companion object {
        fun of(key: String?): RatingBand? = entries.firstOrNull { it.key == key }

        fun of(rating: Int): RatingBand = when {
            rating < 800 -> Under800
            rating < 1200 -> From800
            rating < 1600 -> From1200
            rating < 2000 -> From1600
            else -> From2000
        }
    }
}

/**
 * The level that a linked account speaks for.
 *
 * @property source `chesscom:rapid`
 * @property shownRating the number on the other site
 */
internal data class BandSuggestion(
    val band: RatingBand,
    val source: String,
    val initialRating: Int,
    val provider: AccountProvider,
    val pool: TimeClass,
    val shownRating: Int,
) {
    companion object {
        /**
         * The pool with the most games, best with ten or more; on a tie rapid, blitz, bullet, daily, classical. Lichess numbers
         * are higher than Chess.com's for the same strength.
         */
        fun of(ratings: AccountRatings, provider: AccountProvider): BandSuggestion? {
            val order = listOf(TimeClass.Rapid, TimeClass.Blitz, TimeClass.Bullet, TimeClass.Daily, TimeClass.Classical)
                .filter { provider == AccountProvider.Lichess || it != TimeClass.Classical }
                .mapNotNull { pool -> ratings.of(pool)?.takeIf { it.games > 0 }?.let { pool to it } }
            // maxBy takes the first of equals, which is the order above.
            val (pool, best) = order.filter { it.second.games >= ENOUGH_GAMES }.ifEmpty { order }.maxByOrNull { it.second.games } ?: return null
            val rating = best.rating - when {
                provider != AccountProvider.Lichess -> 0
                pool == TimeClass.Bullet -> 50
                pool == TimeClass.Daily -> 0
                else -> 100
            }
            return BandSuggestion(
                RatingBand.of(rating), "${provider.key}:${pool.key}", rating.coerceIn(LOWEST, HIGHEST), provider, pool, best.rating,
            )
        }

        private const val ENOUGH_GAMES = 10
        private const val LOWEST = 400
        private const val HIGHEST = 2400
    }
}

internal fun AccountRatings.of(pool: TimeClass) = when (pool) {
    TimeClass.Bullet -> bullet
    TimeClass.Blitz -> blitz
    TimeClass.Rapid -> rapid
    TimeClass.Classical -> classical
    TimeClass.Daily -> daily
    TimeClass.Untimed, TimeClass.Unknown -> null
}

internal val AccountProvider.siteName: String get() = if (this == AccountProvider.Lichess) "Lichess" else "Chess.com"

internal val TimeClass.title: String
    get() = when (this) {
        TimeClass.Bullet -> "Bullet"
        TimeClass.Blitz -> "Blitz"
        TimeClass.Rapid -> "Rapid"
        TimeClass.Classical -> "Classical"
        TimeClass.Daily -> "Daily"
        TimeClass.Untimed, TimeClass.Unknown -> "Games"
    }

// Goals

/** [weight]: its share of the day. Null: any time. [task] and [note]: what the day has for it. */
internal enum class Goal(val key: String, val title: String, val weight: Double?, val task: String, val note: String) {
    StopBlundering("stop_blundering", "Stop blundering", 0.45, "Mistake Bank review", "Positions from your own games"),
    LearnOpenings("learn_openings", "Learn openings", 0.25, "Opening line", "One line you actually play"),
    ImproveEndgames("improve_endgames", "Improve endgames", 0.25, "Endgame drill", "King and pawn technique"),
    StudyLegends("study_legends", "Study legends", 0.3, "Legend position", "Play a famous moment"),
    PlayFriends("play_friends", "Play friends", null, "Challenge a friend", "Send a link from any position"),
    ;

    companion object {
        /** What is chosen before the person chooses. */
        val first = setOf(StopBlundering, StudyLegends)
    }
}

/** "Your Day": how the minutes fall on the goals (`apps/web/lib/onboarding/day-preview.ts`). */
internal data class SampleDay(val rows: List<Row>, val total: Int) {
    /** [minutes] null: any time. */
    data class Row(val goal: Goal, val minutes: Int?)

    companion object {
        /** [total] can be more than [minutes] when every row is down to one minute. */
        fun of(goals: Set<Goal>, minutes: Int): SampleDay {
            val timed = Goal.entries.filter { it in goals && it.weight != null }
            val parts = timed.zip(split(minutes, timed.mapNotNull(Goal::weight))).toMap()
            return SampleDay(Goal.entries.filter { it in goals }.map { Row(it, parts[it]) }, if (parts.isEmpty()) minutes else parts.values.sum())
        }

        /** Every part has at least a minute; what rounding leaves over goes to, or comes from, the heaviest one. */
        fun split(total: Int, weights: List<Double>): List<Int> {
            if (weights.isEmpty()) return emptyList()
            val parts = weights.map { (total * it / weights.sum()).roundToInt().coerceAtLeast(1) }.toMutableList()
            // Sorting keeps the order of equals.
            val order = weights.indices.sortedByDescending { weights[it] }
            while (parts.sum() < total) parts[order[0]] += 1
            while (parts.sum() > total) {
                val part = order.firstOrNull { parts[it] > 1 } ?: break
                parts[part] -= 1
            }
            return parts
        }
    }
}
