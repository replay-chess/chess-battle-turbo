package tech.playchess.replaychess.feature.tournaments.support

import tech.playchess.replaychess.core.data.model.InviteState
import tech.playchess.replaychess.core.data.model.MyTournamentRow
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentDetail
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.route.WebAddress

// What an arena is doing at a moment. The server names a phase, and time goes on after its answer, so the phase is worked out
// again here (ports of packages/domain/src/tournaments/{phase,slot}.ts and apps/web/features/tournaments/derive.ts). Times are
// epoch milliseconds of the server's clock.

/** "Starting soon": this long before the start. */
internal const val STARTING_SOON = 600_000L

/** Late entries end this long before the arena does. */
private const val LATE_ENTRY_CLOSES_BEFORE = 600_000L
private const val LOBBY_OPENS_BEFORE = 3_600_000L

internal val TournamentCard.startsMillis: Long get() = startsAt.isoMillis() ?: 0
internal val TournamentCard.lobbyMillis: Long get() = lobbyOpensAt.isoMillis() ?: (startsMillis - LOBBY_OPENS_BEFORE)
internal val TournamentCard.endsMillis: Long? get() = endsAt.isoMillis()
internal val TournamentCard.finishedMillis: Long get() = finishedAt.isoMillis() ?: endsMillis ?: startsMillis
internal val TournamentCard.lateEntryMillis: Long? get() = lateJoinUntil.isoMillis() ?: endsMillis?.minus(LATE_ENTRY_CLOSES_BEFORE)

internal fun TournamentCard.phaseAt(now: Long): TournamentPhase = when (phase) {
    TournamentPhase.Upcoming, TournamentPhase.Lobby -> if (now >= lobbyMillis) TournamentPhase.Lobby else TournamentPhase.Upcoming
    TournamentPhase.Live, TournamentPhase.Finishing -> {
        val end = endsMillis
        if (end != null && now >= end) TournamentPhase.Finishing else TournamentPhase.Live
    }
    TournamentPhase.Finished, TournamentPhase.Cancelled, TournamentPhase.Unknown -> phase
}

internal val TournamentPhase.isRunning: Boolean get() = this == TournamentPhase.Live || this == TournamentPhase.Finishing

/** Whether somebody can join now. */
internal fun TournamentCard.joinStateAt(now: Long): InviteState {
    val phase = phaseAt(now)
    val cap = cap
    return when {
        phase == TournamentPhase.Cancelled -> InviteState.Cancelled
        cap != null && players >= cap -> InviteState.Full
        phase == TournamentPhase.Finishing || phase == TournamentPhase.Finished -> InviteState.Closed
        phase == TournamentPhase.Live -> if (now < (lateEntryMillis ?: Long.MAX_VALUE)) InviteState.LateEntry else InviteState.Closed
        startsMillis - now < STARTING_SOON -> InviteState.StartingSoon
        else -> InviteState.Open
    }
}

internal val InviteState.isOpen: Boolean
    get() = this == InviteState.Open || this == InviteState.StartingSoon || this == InviteState.LateEntry

/** The list it stands in; null for a cancelled one. */
internal fun TournamentCard.tabAt(now: Long): TournamentListTab? = when (phaseAt(now)) {
    TournamentPhase.Live, TournamentPhase.Finishing -> TournamentListTab.Live
    TournamentPhase.Upcoming, TournamentPhase.Lobby -> TournamentListTab.Upcoming
    TournamentPhase.Finished -> TournamentListTab.Finished
    TournamentPhase.Cancelled, TournamentPhase.Unknown -> null
}

/** When it changes its phase next. */
internal fun TournamentCard.nextChangeAfter(now: Long): Long? = when (phaseAt(now)) {
    TournamentPhase.Upcoming -> listOf(lobbyMillis, startsMillis)
    TournamentPhase.Lobby -> listOf(startsMillis)
    TournamentPhase.Live -> listOfNotNull(endsMillis)
    else -> emptyList()
}.filter { it > now }.minOrNull()

internal val TournamentDetail.card: TournamentCard
    get() = TournamentCard(
        ref = ref,
        slug = slug,
        name = name,
        description = description,
        clock = clock,
        durationMinutes = durationMinutes,
        source = source,
        positionsCount = positionsCount,
        players = players,
        cap = cap,
        liveGames = liveGames,
        phase = phase,
        startsAt = startsAt,
        lobbyOpensAt = lobbyOpensAt,
        endsAt = endsAt,
        lateJoinUntil = lateJoinUntil,
        finishedAt = finishedAt,
        scoring = scoring,
        topAvatars = topAvatars,
        visibility = visibility,
    )

/** A row of the list: an arena, and whether the person takes part. */
internal data class ArenaRow(val card: TournamentCard, val isMine: Boolean) {
    val slug: String get() = card.slug

    companion object {
        /** The arenas of a [tab] with the person's marks. Their arenas by invitation, which no list has, come in at their time. */
        fun merged(cards: List<TournamentCard>, mine: List<MyTournamentRow>, tab: TournamentListTab, now: Long): List<ArenaRow> {
            val joined = mine.mapTo(mutableSetOf()) { it.slug }
            val listed = cards.mapTo(mutableSetOf()) { it.slug }
            val rows = cards.map { ArenaRow(it, it.slug in joined) }
            val unlisted = mine.mapNotNull { it.card }.filter { it.slug !in listed && it.tabAt(now) == tab }
            if (unlisted.isEmpty()) return rows
            val all = rows + unlisted.map { ArenaRow(it, isMine = true) }
            return if (tab == TournamentListTab.Finished) {
                all.sortedByDescending { it.card.finishedMillis }
            } else {
                all.sortedBy { it.card.startsMillis }
            }
        }
    }
}

/** What somebody typed or pasted into "Join With an Invite Link": a code, or any link to an arena. */
internal object InviteText {
    fun route(typed: String, router: RouteParser): AppRoute? {
        val text = typed.trim()
        if (text.isEmpty()) return null
        val link = when {
            '/' !in text -> WebAddress.of("join-tournament", text)
            "://" in text || text.startsWith("/") -> text
            else -> "https://$text"
        }
        return router.route(link)?.takeIf {
            it is AppRoute.Tournament || it is AppRoute.TournamentJoin || it is AppRoute.TournamentInvite || it is AppRoute.TournamentResults
        }
    }

    /** `/join-tournament/{code}?i=…`: the code that opens the reads of an arena by invitation. */
    fun codeIn(inviteUrl: String?): String? =
        inviteUrl?.substringAfter("/join-tournament/", "")?.substringBefore('?')?.substringBefore('/')?.ifEmpty { null }
}
