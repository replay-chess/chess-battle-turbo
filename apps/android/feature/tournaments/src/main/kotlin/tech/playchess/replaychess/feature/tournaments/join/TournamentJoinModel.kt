package tech.playchess.replaychess.feature.tournaments.join

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.TournamentsApi
import tech.playchess.replaychess.core.data.model.InviteState
import tech.playchess.replaychess.core.data.model.MyTournament
import tech.playchess.replaychess.core.data.model.Person
import tech.playchess.replaychess.core.data.model.TournamentCard
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.model.TournamentVisibility
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaJoining
import tech.playchess.replaychess.feature.tournaments.support.Go
import tech.playchess.replaychess.feature.tournaments.support.InviteText
import tech.playchess.replaychess.feature.tournaments.support.JoinAnswer
import tech.playchess.replaychess.feature.tournaments.support.JoinGate
import tech.playchess.replaychess.feature.tournaments.support.STARTING_SOON
import tech.playchess.replaychess.feature.tournaments.support.Ways
import tech.playchess.replaychess.feature.tournaments.support.card
import tech.playchess.replaychess.feature.tournaments.support.isOpen
import tech.playchess.replaychess.feature.tournaments.support.isRunning
import tech.playchess.replaychess.feature.tournaments.support.joinStateAt
import tech.playchess.replaychess.feature.tournaments.support.lateEntryMillis
import tech.playchess.replaychess.feature.tournaments.support.phaseAt
import tech.playchess.replaychess.feature.tournaments.support.startsMillis
import tech.playchess.replaychess.feature.tournaments.support.untilNextSecond

/** How the person came to the card. */
internal sealed interface JoinEntry {
    val inviter: String?

    /** `/join-tournament/{code}` */
    data class Invite(val code: String, override val inviter: String?) : JoinEntry

    /** `/t/{slug}/join` */
    data class Arena(val slug: String, val code: String?, override val inviter: String?) : JoinEntry

    val linkCode: String?
        get() = when (this) {
            is Invite -> code
            is Arena -> code
        }
}

internal sealed interface JoinPhase {
    data object Loading : JoinPhase

    data class Failed(val error: ApiError) : JoinPhase

    data object Missing : JoinPhase

    data class Ready(val card: TournamentCard) : JoinPhase
}

/** What the person can do with the arena. */
internal enum class JoinState { Open, StartingSoon, LateEntry, Joined, Full, Closed, Finished, Cancelled }

internal val JoinState.isOpen: Boolean get() = this == JoinState.Open || this == JoinState.StartingSoon || this == JoinState.LateEntry

internal enum class NoticeTone { Info, Good, Warn }

internal data class JoinNotice(val text: String, val tone: NoticeTone = NoticeTone.Info)

internal enum class JoinAction(val title: String) {
    Join("Join Tournament"),
    JoinLate("Join the Arena"),
    OpenLobby("Open Lobby"),
    EnterArena("Enter Arena"),
    Watch("Watch the Arena"),
    SeeResults("See Results"),
    FindAnother("Find Another"),
}

internal data class TournamentJoinState(
    val phase: JoinPhase = JoinPhase.Loading,
    val inviter: Person? = null,
    val me: MyTournament? = null,
    val gate: JoinGate? = null,
    /** The server's time, once a second. */
    val now: Long,
    val isJoining: Boolean = false,
    /** Why the last tap on Join did not work. */
    val problem: String? = null,
) {
    val card: TournamentCard? get() = (phase as? JoinPhase.Ready)?.card

    val untilStart: Long get() = (card?.startsMillis ?: now) - now
    private val isRunning: Boolean get() = card?.phaseAt(now)?.isRunning == true

    val join: JoinState
        get() {
            val card = card ?: return JoinState.Open
            return when (card.phaseAt(now)) {
                TournamentPhase.Cancelled -> JoinState.Cancelled
                TournamentPhase.Finished -> JoinState.Finished
                else -> if (me?.participant == true) {
                    JoinState.Joined
                } else {
                    when (card.joinStateAt(now)) {
                        InviteState.Open, InviteState.Unknown -> JoinState.Open
                        InviteState.StartingSoon -> JoinState.StartingSoon
                        InviteState.LateEntry -> JoinState.LateEntry
                        InviteState.Closed -> JoinState.Closed
                        InviteState.Full -> JoinState.Full
                        InviteState.Cancelled -> JoinState.Cancelled
                    }
                }
            }
        }

    val notice: JoinNotice?
        get() = when (join) {
            JoinState.Open -> null
            JoinState.StartingSoon -> JoinNotice("Starting soon. Join now and you go straight to the lobby.", NoticeTone.Warn)
            JoinState.LateEntry -> {
                val until = card?.lateEntryMillis?.let { " until ${ArenaCopy.time(it)}" }.orEmpty()
                JoinNotice("The arena is running. Late entries are open$until.")
            }
            JoinState.Joined -> if (isRunning) {
                JoinNotice("You’re in. The arena is running.", NoticeTone.Good)
            } else {
                val start = card?.let { ArenaCopy.start(it.startsMillis, now) }.orEmpty()
                JoinNotice("You’re in. The first games are paired at the start: $start.", NoticeTone.Good)
            }
            JoinState.Full -> JoinNotice("Tournament Full. ${ArenaCopy.full(card?.cap)}")
            JoinState.Closed -> JoinNotice("Registration Closed. Late entries are over.")
            JoinState.Finished -> JoinNotice("This arena has finished.")
            JoinState.Cancelled -> JoinNotice("This tournament was cancelled.")
        }

    val action: JoinAction
        get() = when (join) {
            JoinState.Open, JoinState.StartingSoon -> JoinAction.Join
            JoinState.LateEntry -> JoinAction.JoinLate
            JoinState.Joined -> if (isRunning) JoinAction.EnterArena else JoinAction.OpenLobby
            JoinState.Full -> if (isRunning) JoinAction.Watch else JoinAction.FindAnother
            JoinState.Closed -> JoinAction.Watch
            JoinState.Finished -> JoinAction.SeeResults
            JoinState.Cancelled -> JoinAction.FindAnother
        }

    /** "Join Tournament", or what has to be done first. */
    val button: String get() = gate?.title?.takeIf { join.isOpen } ?: action.title

    /** Under the button, when it leads to the membership. */
    val gateNote: String? get() = gate?.note?.takeIf { join.isOpen }
}

/**
 * TN2: the card behind an invitation: what the arena is, and one button (docs/native/analysis/10, section 8.3). It opens
 * without an account.
 */
@HiltViewModel(assistedFactory = TournamentJoinModel.Factory::class)
internal class TournamentJoinModel @AssistedInject constructor(
    @Assisted private val entry: JoinEntry,
    private val api: ApiClient,
    private val session: SessionStore,
    private val clock: ServerClock,
    private val joining: ArenaJoining,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(entry: JoinEntry): TournamentJoinModel
    }

    private val own = MutableStateFlow(TournamentJoinState(now = clock.nowMillis(), gate = JoinGate.of(session.state.value)))
    private var loading: Job? = null
    private var isShown = false

    val ways = Ways()
    val state: StateFlow<TournamentJoinState> = combine(own, session.state) { own, session -> own.copy(gate = JoinGate.of(session)) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, own.value)

    init {
        // Again after the sign-in and after the purchase, which finish the join that began here.
        viewModelScope.launch {
            session.state.map { it.me?.user?.ref to it.me?.entitlement?.entitled }.distinctUntilChanged().drop(1).collect { load() }
        }
    }

    /** While the card is on the screen: loads it, then counts the seconds. */
    suspend fun run() {
        isShown = true
        try {
            load()
            while (true) {
                own.update { it.copy(now = clock.nowMillis()) }
                delay(untilNextSecond(clock.nowMillis()))
            }
        } finally {
            isShown = false
        }
    }

    fun load() {
        loading?.cancel()
        loading = viewModelScope.launch {
            try {
                read()
            } catch (failed: ApiException) {
                own.update {
                    when {
                        failed.error.status == 404 || failed.error.status == 410 -> it.copy(phase = JoinPhase.Missing)
                        it.card == null -> it.copy(phase = JoinPhase.Failed(failed.error))
                        else -> it
                    }
                }
            }
            val card = own.value.card
            if (card != null && own.value.join.isOpen && joining.takesUpIntent(card.slug)) join()
        }
    }

    fun retry() {
        own.update { it.copy(phase = JoinPhase.Loading) }
        load()
    }

    private suspend fun read() {
        val code = entry.linkCode
        if (code != null) {
            val invitation = api.send(TournamentsApi.invite(code, entry.inviter)).data
            val me = myState(invitation.tournament.slug)
            own.update { it.copy(phase = JoinPhase.Ready(invitation.tournament), inviter = invitation.inviter, me = me ?: it.me) }
        } else {
            val slug = (entry as JoinEntry.Arena).slug
            // A participant's answer has the code that opens an arena by invitation.
            val me = myState(slug)
            val card = api.send(TournamentsApi.tournament(slug, me?.accessCode ?: InviteText.codeIn(me?.inviteUrl))).data.tournament.card
            own.update { it.copy(phase = JoinPhase.Ready(card), me = me ?: it.me) }
        }
        own.update { it.copy(now = clock.nowMillis()) }
    }

    private suspend fun myState(slug: String): MyTournament? {
        if (session.state.value !is SessionState.SignedIn) return null
        return try {
            api.send(TournamentsApi.myState(slug)).data
        } catch (_: ApiException) {
            null
        }
    }

    // Buttons

    fun act() {
        val card = own.value.card ?: return
        when (own.value.action) {
            JoinAction.Join, JoinAction.JoinLate -> viewModelScope.launch { join() }
            JoinAction.OpenLobby, JoinAction.EnterArena, JoinAction.Watch -> openArena()
            JoinAction.SeeResults -> ways.go(Go.Replace(AppRoute.TournamentResults(card.slug, codeFor(card))))
            JoinAction.FindAnother -> openList()
        }
    }

    fun openList() = ways.go(Go.Replace(AppRoute.Tournaments()))

    private suspend fun join() {
        val card = own.value.card ?: return
        if (own.value.isJoining) return
        own.update { it.copy(isJoining = true, problem = null) }
        val answer = try {
            joining.join(card.slug, entry.linkCode ?: own.value.me?.accessCode, card.cap)
        } finally {
            own.update { it.copy(isJoining = false) }
        }
        when (answer) {
            is JoinAnswer.Gated -> ways.go(answer.way)
            is JoinAnswer.Refused -> {
                own.update { it.copy(problem = answer.text) }
                if (answer.isChanged) load()
            }
            is JoinAnswer.Joined -> {
                val me = answer.joined.me
                own.update { it.copy(me = me, phase = JoinPhase.Ready(card.copy(players = me.of)), now = clock.nowMillis()) }
                // With little time left the lobby opens by itself.
                if (own.value.untilStart < STARTING_SOON) {
                    delay(JOINED_SHOWN)
                    if (isShown) openArena()
                }
            }
        }
    }

    private fun openArena() {
        val card = own.value.card ?: return
        ways.go(Go.Replace(AppRoute.Tournament(card.slug, inviteCode = codeFor(card))))
    }

    private fun codeFor(card: TournamentCard): String? =
        if (card.visibility == TournamentVisibility.Invite) entry.linkCode ?: own.value.me?.accessCode else null

    private companion object {
        const val JOINED_SHOWN = 1_500L
    }
}
