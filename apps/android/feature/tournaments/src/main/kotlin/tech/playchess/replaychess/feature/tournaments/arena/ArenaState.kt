package tech.playchess.replaychess.feature.tournaments.arena

import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.InviteState
import tech.playchess.replaychess.core.data.model.MyTournament
import tech.playchess.replaychess.core.data.model.NoticeArea
import tech.playchess.replaychess.core.data.model.NoticeMode
import tech.playchess.replaychess.core.data.model.Participant
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.Standings
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.data.model.TopBoard
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.TournamentSnapshot
import tech.playchess.replaychess.core.data.model.TournamentVisibility
import tech.playchess.replaychess.core.data.route.ArenaView
import tech.playchess.replaychess.core.data.route.ReportTarget
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.arena.ArenaLive
import tech.playchess.replaychess.core.realtime.arena.ArenaPairing
import tech.playchess.replaychess.core.realtime.arena.PairingState
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.JoinGate
import tech.playchess.replaychess.feature.tournaments.support.card
import tech.playchess.replaychess.feature.tournaments.support.endsMillis
import tech.playchess.replaychess.feature.tournaments.support.isRunning
import tech.playchess.replaychess.feature.tournaments.support.joinStateAt
import tech.playchess.replaychess.feature.tournaments.support.key
import tech.playchess.replaychess.feature.tournaments.support.lobbyMillis
import tech.playchess.replaychess.feature.tournaments.support.phaseAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis

internal sealed interface ArenaPhase {
    data object Loading : ArenaPhase

    data class Failed(val error: ApiError) : ArenaPhase

    data object Missing : ArenaPhase

    /** [reason]: "not_enough_players", "admin", "stale" */
    data class Cancelled(val reason: String?) : ArenaPhase

    data object Ready : ArenaPhase
}

internal enum class ArenaStage { Lobby, Live }

/** What the card at the bottom of the running arena shows. */
internal sealed interface PairingView {
    data object Idle : PairingView

    data object Searching : PairingView

    data object Matched : PairingView

    data object InGame : PairingView

    /** No new games any more. */
    data object Closed : PairingView

    data class Watching(val canJoin: Boolean) : PairingView
}

/** [closes]: the person can take it away. */
internal data class ArenaNotice(val text: String, val isWarning: Boolean = false, val closes: Boolean = false)

/** A button that waits for the server. */
internal enum class ArenaTask { Joining, Starting, Ending, Leaving, LoadingMore }

/** One player of the lobby. Somebody who has deleted their account has no reference. */
internal val Participant.key: String get() = player.ref ?: "seed-$seed"

internal data class ArenaState(
    /** The server's time, once a second. */
    val now: Long,
    val phase: ArenaPhase = ArenaPhase.Loading,
    val view: ArenaView = ArenaView.Standings,
    val snapshot: TournamentSnapshot? = null,
    val me: MyTournament? = null,
    val myRef: String? = null,
    val gate: JoinGate? = null,
    val participants: List<Participant>? = null,
    /** The next page of the players. */
    val morePlayers: String? = null,
    val playersFailed: Boolean = false,
    /** The answer to a search in the players. */
    val found: List<Participant>? = null,
    /** The loaded rows from the first place on. */
    val standings: Standings? = null,
    val standingsFailed: Boolean = false,
    val live: ArenaLive = ArenaLive(),
    val pairing: ArenaPairing = ArenaPairing(),
    val connection: RealtimeStatus = RealtimeStatus.Idle,
    val system: SystemNotice? = null,
    val running: Set<ArenaTask> = emptySet(),
    /** Why Find Match did not search. */
    val findProblem: String? = null,
    /** Until then Find Match is closed. */
    val findAgainAt: Long = 0,
    /** The link that brought the person here. */
    val linkCode: String? = null,
    val siteOrigin: String = "",
) {
    val card: TournamentCard? = snapshot?.tournament?.card
    val isSignedIn: Boolean get() = gate != JoinGate.SignedOut

    /** Opens the reads of an arena by invitation. */
    val code: String? get() = linkCode ?: me?.accessCode

    val stage: ArenaStage get() = if (card?.phaseAt(now)?.isRunning == true) ArenaStage.Live else ArenaStage.Lobby

    // Time

    /** No new games: the last ones end. */
    val isClosed: Boolean get() = card?.phaseAt(now) == TournamentPhase.Finishing
    /** The start may move while the lobby is open. */
    val startsAt: Long get() = live.delayedTo ?: card?.startsMillis ?: now
    val untilStart: Long get() = maxOf(0, startsAt - now)
    val untilEnd: Long get() = maxOf(0, (card?.endsMillis ?: now) - now)
    val isEndingSoon: Boolean get() = stage == ArenaStage.Live && !isClosed && untilEnd <= LAST_GAMES

    /** How much of the time before the start is over. */
    val lobbyShare: Float
        get() {
            val whole = startsAt - (card?.lobbyMillis ?: startsAt)
            return if (whole > 0) (1 - untilStart / whole.toFloat()).coerceIn(0f, 1f) else 0f
        }

    // The lobby

    /** The person first, then by seed. */
    val players: List<Participant>
        get() {
            if (found != null) return found
            val all = participants.orEmpty()
            val mine = all.firstOrNull { isMe(it.player) } ?: return all
            return listOf(mine) + (all - mine)
        }

    fun isMe(player: Person): Boolean = player.ref != null && player.ref == myRef

    fun justJoined(player: Person): Boolean = live.justJoined[player.ref]?.let { now - it < ArenaLive.JUST_JOINED } == true

    val hasMorePlayers: Boolean get() = morePlayers != null && found == null

    val inviteUrl: String?
        get() = me?.inviteUrl ?: card?.takeIf { it.isPublic }?.let { "$siteOrigin/t/${it.slug}/join" }

    val shareText: String
        get() = card?.let { "Join me in the ${it.name} on ReplayChess: ${it.clock.label}, ${ArenaCopy.start(startsAt, now)}." }.orEmpty()

    /** Somebody else made this arena: its name and its words can be reported. */
    val reportTarget: ReportTarget?
        get() {
            val tournament = snapshot?.tournament ?: return null
            val host = tournament.host ?: return null
            val ref = host.ref?.takeIf { it != myRef } ?: return null
            return ReportTarget.Tournament(tournament.name, ref, host.displayName)
        }

    // The running arena

    val hasMoreStandings: Boolean get() = standings != null && standings.rows.isNotEmpty() && standings.rows.size < standings.total
    val topBoard: TopBoard? get() = if (live.isKnown) live.topBoard else snapshot?.topBoardHint
    val liveGames: Int get() = live.liveGames ?: card?.liveGames ?: 0

    /** The person's own row, also when it is on a page that is not loaded. */
    val myRow: StandingRow? get() = standings?.rows?.firstOrNull { isMe(it.player) } ?: me?.row
    val myKey: String? get() = myRow?.key

    /** What the server searches with. */
    val rating: Int? get() = me?.row?.player?.rating

    val pairingView: PairingView
        get() = when (pairing.state) {
            PairingState.Matched -> PairingView.Matched
            PairingState.InGame -> PairingView.InGame
            PairingState.Searching -> PairingView.Searching
            PairingState.Idle -> when {
                me?.participant != true -> PairingView.Watching(canJoin = card?.joinStateAt(now) == InviteState.LateEntry)
                isClosed -> PairingView.Closed
                else -> PairingView.Idle
            }
        }

    val isPaused: Boolean get() = system?.mode == NoticeMode.Active && system.affects.any { it == NoticeArea.All || it == NoticeArea.Online }
    val isConnected: Boolean get() = connection == RealtimeStatus.Live

    /** The connection is being made again. The first one, when the screen opens, is quick and not worth a word. */
    val isReconnecting: Boolean get() = isSignedIn && (connection == RealtimeStatus.Reconnecting || connection == RealtimeStatus.Offline)
    val canFind: Boolean get() = isConnected && !isPaused && now >= findAgainAt
    val searched: Long get() = pairing.since?.let { maxOf(0, now - it) } ?: 0
    val isSearchSlow: Boolean get() = searched >= SLOW_SEARCH

    val notice: ArenaNotice?
        get() {
            val banner = pairing.banner
            return when {
                isPaused -> ArenaNotice(ArenaCopy.PAUSED, isWarning = true)
                findProblem != null -> ArenaNotice(findProblem, closes = true)
                banner != null -> ArenaNotice(ArenaCopy.searchEnded(banner, me?.row?.score), closes = true)
                isEndingSoon && (pairingView == PairingView.Idle || pairingView == PairingView.Searching) ->
                    ArenaNotice(ArenaCopy.ENDING_SOON, isWarning = true)
                else -> null
            }
        }

    companion object {
        /** The last two minutes. */
        const val LAST_GAMES = 120_000L
        private const val SLOW_SEARCH = 60_000L
    }
}

private val TournamentCard.isPublic: Boolean get() = visibility == TournamentVisibility.Public

internal val TournamentCard.isInvite: Boolean get() = visibility == TournamentVisibility.Invite
