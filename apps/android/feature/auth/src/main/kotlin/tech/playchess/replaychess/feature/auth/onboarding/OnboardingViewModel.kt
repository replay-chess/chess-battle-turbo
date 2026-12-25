package tech.playchess.replaychess.feature.auth.onboarding

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.LinkedAccountsApi
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.ImportOverview
import tech.playchess.replaychess.core.data.model.ImportPhase
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.LinkContext
import tech.playchess.replaychess.core.data.model.LinkedAnswer
import tech.playchess.replaychess.core.data.model.LookupStatus
import tech.playchess.replaychess.core.data.model.MeAccount
import tech.playchess.replaychess.core.data.model.OnboardingChange
import tech.playchess.replaychess.core.data.model.OnboardingView
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.purchase.PurchaseAnswer
import tech.playchess.replaychess.core.data.purchase.PurchaseCenter
import tech.playchess.replaychess.core.data.purchase.PurchaseSource
import tech.playchess.replaychess.core.data.purchase.StoreActivity
import tech.playchess.replaychess.core.data.purchase.StoreOffers
import tech.playchess.replaychess.core.data.purchase.StorePlan
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.OnboardingStep
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.LichessReturn
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.me
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds

/** The set-up from "Welcome" to "You’re Set" (ON1 to ON8, docs/native/analysis/11, section 3). [asked]: null, the person's own step. */
@HiltViewModel(assistedFactory = OnboardingViewModel.Factory::class)
internal class OnboardingViewModel @AssistedInject constructor(
    @Assisted asked: OnboardingStep?,
    private val api: ApiClient,
    private val session: SessionStore,
    private val purchases: PurchaseCenter,
    private val lichess: LichessGateway,
    private val returns: LichessReturns,
    private val preferences: PreferencesStore,
    private val analytics: Analytics,
    private val serverClock: ServerClock,
    private val config: AppConfig,
    private val saved: SavedStateHandle,
    @AppScope private val scope: CoroutineScope,
) : ViewModel() {
    @AssistedFactory
    interface Factory {
        fun create(asked: OnboardingStep?): OnboardingViewModel
    }

    val username = TextFieldState()

    private val mutable: MutableStateFlow<OnboardingState>
    val state: StateFlow<OnboardingState>

    /** Counts on while the phone sleeps, and nobody can set it. */
    internal var clock: () -> Long = SystemClock::elapsedRealtime

    private var enteredAt = 0L
    private var stepWork: Job? = null
    private var countdown: Job? = null

    /** What the server has not taken yet. */
    private var unsaved: OnboardingChange? = null
    private var completed: OnboardingView? = null
    private var linkKey = UUID.randomUUID().toString()

    /** Where the import stood when it was first seen: ref, time, games. */
    private var importStart: Triple<String, Long, Int>? = null

    init {
        val me = session.state.value.me
        val onboarding = me?.onboarding
        val goals = Goal.entries.filter { it.key in onboarding?.goals.orEmpty() }.toSet()
        mutable = MutableStateFlow(
            OnboardingState(
                step = asked ?: me?.let(OnboardingRules::start) ?: OnboardingStep.Welcome,
                me = me,
                purchases = purchases.state.value,
                band = RatingBand.of(onboarding?.ratingBand),
                goals = goals.ifEmpty { Goal.first },
                minutes = onboarding?.dailyMinutes?.takeIf { it in MINUTES } ?: MINUTES[1],
            ),
        )
        state = mutable.asStateFlow()
        viewModelScope.launch { session.state.collect { now -> now.me?.let { me -> mutable.update { it.copy(me = me) } } } }
        viewModelScope.launch { purchases.state.collect { now -> mutable.update { it.copy(purchases = now) } } }
        viewModelScope.launch {
            // An approval, or a payment that came through: the session knows it before this screen does.
            mutable.map { it.isMember }.distinctUntilChanged().collect { isMember ->
                val step = mutable.value.step
                val isPaying = mutable.value.purchases.activity != StoreActivity.None
                if (isMember && !isPaying && step in setOf(OnboardingStep.Plan, OnboardingStep.Activating)) show(OnboardingStep.Done)
            }
        }
        viewModelScope.launch { returns.pending.filterNotNull().collect(::lichessCameBack) }
        entered()
        viewModelScope.launch { mutable.map { it.purchases to it.isMember }.distinctUntilChanged().collect { followPurchase() } }
    }

    private val now: OnboardingState get() = mutable.value

    val zone: ZoneId get() = now.me?.user?.timeZone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.systemDefault()
    val time: Instant get() = Instant.ofEpochMilli(serverClock.nowMillis())

    // Moving

    /** Work that belongs to the step on the screen. */
    private fun entered() {
        analytics.track("onb_step_viewed", mapOf("step" to now.step.key))
        enteredAt = clock()
        stepWork?.cancel()
        stepWork = viewModelScope.launch {
            when (now.step) {
                OnboardingStep.Welcome -> if (now.purchases.offers !is StoreOffers.Ready) purchases.load()
                OnboardingStep.Confirm -> readCandidate()
                OnboardingStep.Level -> readSuggestion()
                OnboardingStep.Plan -> enteredPlan()
                OnboardingStep.Done -> finish()
                OnboardingStep.Link, OnboardingStep.Goals, OnboardingStep.Activating -> Unit
            }
        }
    }

    private fun show(step: OnboardingStep) {
        if (step == now.step) return
        mutable.update { it.copy(step = step) }
        entered()
    }

    private fun go(next: OnboardingStep) {
        analytics.track("onb_step_completed", mapOf("step" to now.step.key, "ms_on_step" to clock() - enteredAt))
        show(next)
    }

    fun back() {
        if (!now.isBusy) now.previous?.let(::show)
    }

    fun signOut() {
        analytics.track("onb_signed_out", mapOf("step" to now.step.key))
        scope.launch { session.signOut() }
    }

    fun noticeShown() = mutable.update { it.copy(notice = null) }

    // Welcome

    fun start() {
        analytics.track("onb_get_started_clicked")
        val next = if (now.linked.isEmpty()) OnboardingStep.Link else OnboardingStep.Level
        save(OnboardingChange(step = next.key), next)
    }

    // Accounts

    /** The answer below the field, while the field still says what it is about. */
    fun lookupOf(state: OnboardingState): Lookup? = state.lookup?.takeIf { it == Lookup.Limited || state.lookedUp == username.text.toString() }

    fun lookUp() {
        if (now.isBusy || now.lookup == Lookup.Limited) return
        val typed = username.text.toString()
        val name = OnboardingRules.username(typed)
        if (name == null) {
            val problem = if (typed.isBlank()) "Type your username, or skip this for now." else WRONG_FORMAT
            return mutable.update { it.copy(lookup = Lookup.Problem(problem), lookedUp = typed) }
        }
        analytics.track("onb_link_lookup_submitted", mapOf("provider" to "chesscom"))
        doing(OnboardingWork.LookingUp) {
            val answer = try {
                Lookup.Found(api.send(LinkedAccountsApi.lookupChessCom(name)).data)
            } catch (e: ApiException) {
                notFound(name, e.error)
            }
            mutable.update { it.copy(lookup = answer, lookedUp = typed) }
        }
    }

    private fun notFound(name: String, error: ApiError): Lookup = when (error.code) {
        ApiErrorCode.NOT_FOUND -> Lookup.NotFound(name)
        ApiErrorCode.VALIDATION_FAILED -> Lookup.Problem(WRONG_FORMAT)
        ApiErrorCode.CONFLICT -> Lookup.LinkedElsewhere
        ApiErrorCode.RATE_LIMITED -> Lookup.Limited.also { countDown(error) }
        else -> Lookup.Problem(if (error.isConnectionProblem) NO_SERVER else "Chess.com didn’t answer. Try again in a moment.")
    }

    /** The seconds of a limit run down on the screen; at the end it is gone. */
    private fun countDown(error: ApiError) {
        val end = clock() + (error.retryAfterSeconds ?: USUAL_LIMIT) * 1_000L
        countdown?.cancel()
        countdown = viewModelScope.launch {
            while (true) {
                val left = ((end - clock()).coerceAtLeast(0) + 999) / 1_000
                mutable.update { it.copy(secondsLeft = left.toInt()) }
                if (left <= 0) break
                delay(1.seconds)
            }
            mutable.update { if (it.lookup == Lookup.Limited) it.copy(lookup = null) else it }
        }
    }

    fun continueFromLink() {
        val found = lookupOf(now) as? Lookup.Found
        when {
            found != null && found.account.status == LookupStatus.Private -> save(toLevel, OnboardingStep.Level)
            found != null -> {
                mutable.update { it.copy(candidate = Candidate(AccountProvider.ChessCom, found.account)) }
                linkKey = UUID.randomUUID().toString()
                go(OnboardingStep.Confirm)
            }
            now.linked.isNotEmpty() && username.text.isBlank() -> save(toLevel, OnboardingStep.Level)
            else -> lookUp()
        }
    }

    fun skipLinking() {
        analytics.track("onb_step_skipped", mapOf("step" to "link"))
        save(toLevel, OnboardingStep.Level, OnboardingWork.Skipping)
    }

    // Lichess: the browser has the person now, and a link brings them back, even when the system has stopped the app meanwhile.

    fun connectLichess(context: Context) {
        if (now.isBusy) return
        val request = LichessRequest.random()
        returns.consume()
        saved[KEY_VERIFIER] = request.verifier
        saved[KEY_STATE] = request.state
        saved[KEY_ASKED_AT] = System.currentTimeMillis()
        mutable.update { it.copy(work = OnboardingWork.Lichess, lichessProblem = null) }
        analytics.track("onb_link_lichess_clicked")
        if (!lichess.open(context, request.address(config.environment == "production"))) endLichess(LichessFailure.NoBrowser)
    }

    /** The app is on the screen again. Without an answer from Lichess the person closed the page. */
    fun resumed() {
        if (saved.get<String>(KEY_VERIFIER) == null) return
        viewModelScope.launch {
            // The link comes with the return, or right after it.
            delay(700.milliseconds)
            if (saved.get<String>(KEY_VERIFIER) != null && returns.pending.value == null) endLichess(null)
        }
    }

    private fun endLichess(failure: LichessFailure?) {
        listOf(KEY_VERIFIER, KEY_STATE, KEY_ASKED_AT).forEach { saved.remove<Any>(it) }
        mutable.update { it.copy(work = it.work.takeIf { work -> work != OnboardingWork.Lichess }, lichessProblem = failure?.message) }
    }

    private suspend fun lichessCameBack(answer: LichessReturn) {
        val verifier: String? = saved[KEY_VERIFIER]
        val key: String? = saved[KEY_STATE]
        // Not asked for here: the settings link accounts as well.
        if (verifier == null || key == null) return
        returns.consume()
        val request = LichessRequest(verifier, key)
        val age = System.currentTimeMillis() - (saved.get<Long>(KEY_ASKED_AT) ?: 0)
        val failure = if (age > LICHESS_VALID) LichessFailure.Stale else request.failureOf(answer)
        val exchange = request.exchange(answer)
        endLichess(failure)
        if (failure != null || exchange == null) return
        mutable.update { it.copy(work = OnboardingWork.Lichess) }
        try {
            take(api.send(LinkedAccountsApi.linkLichess(exchange, UUID.randomUUID().toString())).data)
        } catch (e: ApiException) {
            val problem = when {
                e.error.code == ApiErrorCode.CONFLICT && e.error.reason == "already_linked" ->
                    "You already have a Lichess account linked. Disconnect it in Settings first."
                e.error.code == ApiErrorCode.CONFLICT -> "This Lichess account is linked to another ReplayChess account."
                e.error.code == ApiErrorCode.RATE_LIMITED -> TOO_MANY
                e.error.isConnectionProblem -> NO_SERVER
                else -> LichessFailure.Unreachable.message
            }
            return mutable.update { it.copy(work = null, lichessProblem = problem) }
        }
        analytics.track("onb_link_lichess_result", mapOf("result" to "linked", "reason" to "unknown"))
        mutable.update { it.copy(work = null, candidate = Candidate(AccountProvider.Lichess)) }
        go(OnboardingStep.Confirm)
    }

    private fun take(answer: LinkedAnswer) {
        val account = answer.account
        session.update { me ->
            me.copy(
                accounts = me.accounts.filter { it.provider != account.provider } +
                    MeAccount(account.provider, account.username, account.status, account.lastSyncAt),
                onboarding = answer.onboarding?.takeIf { !it.done } ?: me.onboarding,
            )
        }
        BandSuggestion.of(account.ratings, account.provider)?.let(::suggest)
    }

    // Is this you?

    fun loadCandidate() {
        stepWork?.cancel()
        stepWork = viewModelScope.launch { readCandidate() }
    }

    private suspend fun readCandidate() {
        // After a restart: Lichess was linked, and nobody has said yes yet.
        val candidate = now.candidate
            ?: Candidate(if (now.linked(AccountProvider.Lichess) != null) AccountProvider.Lichess else AccountProvider.ChessCom)
        if (candidate.recent is Candidate.Recent.Games) return
        var next = candidate.copy(problem = null, isLinkedElsewhere = false, recent = Candidate.Recent.Loading)
        mutable.update { it.copy(candidate = next, secondsLeft = 0) }
        next = try {
            val name = next.account?.profile?.username?.takeIf { next.provider == AccountProvider.ChessCom }
            val preview = api.send(LinkedAccountsApi.preview(next.provider, name)).data
            next.copy(
                account = next.account ?: preview.account,
                recent = preview.recent?.let { Candidate.Recent.Games(it) } ?: Candidate.Recent.Unavailable,
            )
        } catch (e: ApiException) {
            val problem = when {
                // With an account from the search the page is useful without its last games.
                next.account != null -> null
                e.error.code == ApiErrorCode.RATE_LIMITED -> "Too many attempts.".also { countDown(e.error) }
                e.error.isConnectionProblem -> NO_SERVER
                else -> "${next.provider.siteName} didn’t answer. Try again in a moment."
            }
            next.copy(recent = Candidate.Recent.Unavailable, problem = problem)
        }
        mutable.update { if (it.candidate?.provider == next.provider) it.copy(candidate = next) else it }
    }

    fun thatsMe() {
        val candidate = now.candidate
        val account = candidate?.account
        if (now.isBusy || account == null) return
        mutable.update { it.copy(candidate = candidate.copy(problem = null, isLinkedElsewhere = false)) }
        analytics.track("onb_confirm_accepted", mapOf("provider" to candidate.provider.key))
        if (candidate.provider != AccountProvider.ChessCom) return save(toLevel, OnboardingStep.Level)
        doing(OnboardingWork.Linking) {
            try {
                take(api.send(LinkedAccountsApi.linkChessCom(account.profile.username, LinkContext.Onboarding, linkKey)).data)
            } catch (e: ApiException) {
                // The same key again: a link that was made while the answer got lost is not made twice.
                if (e.error.code != ApiErrorCode.CONFLICT || e.error.reason != "already_linked") return@doing notLinked(e.error)
                session.refresh()
            }
            mutable.update { it.copy(work = null) }
            go(OnboardingStep.Level)
        }
    }

    private fun notLinked(error: ApiError) {
        val isElsewhere = error.code == ApiErrorCode.CONFLICT && error.reason != "profile_closed"
        val problem = when {
            isElsewhere -> LINKED_ELSEWHERE
            error.code == ApiErrorCode.CONFLICT -> "Chess.com says this account is closed."
            error.code == ApiErrorCode.RATE_LIMITED -> TOO_MANY
            error.isConnectionProblem -> NO_SERVER
            error.code == ApiErrorCode.UPSTREAM_UNAVAILABLE -> "Chess.com didn’t answer. Try again in a moment."
            else -> "Couldn’t link the account. Try again."
        }
        mutable.update { it.copy(candidate = it.candidate?.copy(problem = problem, isLinkedElsewhere = isElsewhere)) }
    }

    fun notMe() {
        val provider = now.candidate?.provider
        if (now.isBusy || provider == null) return
        analytics.track("onb_confirm_not_me", mapOf("provider" to provider.key))
        if (provider != AccountProvider.Lichess) return forgetCandidate()
        doing(OnboardingWork.Unlinking) {
            try {
                api.send(LinkedAccountsApi.unlink(provider, deleteGames = false))
            } catch (_: ApiException) {
                return@doing mutable.update {
                    it.copy(candidate = it.candidate?.copy(problem = "Couldn’t remove the Lichess link. Try again."))
                }
            }
            session.update { me -> me.copy(accounts = me.accounts.filter { it.provider != provider }) }
            forgetCandidate()
        }
    }

    private fun forgetCandidate() {
        val wasTyped = now.candidate?.provider == AccountProvider.ChessCom
        username.clearText()
        mutable.update { it.copy(candidate = null, suggestion = null, lookup = null, asksForName = wasTyped) }
        show(OnboardingStep.Link)
    }

    // Level

    private fun suggest(found: BandSuggestion) = mutable.update {
        // Somebody who picked a level by hand keeps it.
        val isOwnChoice = it.band != null && it.me?.onboarding?.ratingBandSource == SELF
        it.copy(suggestion = found, band = if (isOwnChoice) it.band else found.band)
    }

    private suspend fun readSuggestion() {
        if (now.suggestion != null || now.linked.isEmpty()) return
        val accounts = answerOf(LinkedAccountsApi.list())?.items ?: return
        val found = accounts.firstNotNullOfOrNull { BandSuggestion.of(it.ratings, it.provider) } ?: return
        // A level that was picked while the answer was on its way stays.
        mutable.update { if (it.suggestion != null) it else it.copy(suggestion = found, band = it.band ?: found.band) }
    }

    fun pick(band: RatingBand) = mutable.update { it.copy(band = band) }

    fun saveLevel() {
        val band = now.band ?: return
        val suggestion = now.suggestion
        val source = if (band == suggestion?.band) suggestion.source else SELF
        val how = if (source != SELF) "suggested" else if (suggestion == null) "manual" else "changed"
        analytics.track("onb_level_selected", mapOf("band" to band.key, "source" to how))
        save(
            OnboardingChange(
                step = OnboardingStep.Goals.key, ratingBand = band.key, ratingBandSource = source, initialRating = now.startRating,
            ),
            OnboardingStep.Goals,
        )
    }

    fun skipLevel() {
        analytics.track("onb_step_skipped", mapOf("step" to "level"))
        save(OnboardingChange(step = OnboardingStep.Goals.key), OnboardingStep.Goals, OnboardingWork.Skipping)
    }

    // Goals

    fun toggle(goal: Goal) = mutable.update { it.copy(goals = if (goal in it.goals) it.goals - goal else it.goals + goal) }

    fun pickMinutes(minutes: Int) = mutable.update { it.copy(minutes = minutes) }

    private val afterGoals get() = if (now.isMember) OnboardingStep.Done else OnboardingStep.Plan

    fun saveGoals() {
        if (now.goals.isEmpty()) return
        val goals = Goal.entries.filter { it in now.goals }.map(Goal::key)
        save(OnboardingChange(step = OnboardingStep.Plan.key, goals = goals, dailyMinutes = now.minutes), afterGoals)
    }

    fun skipGoals() {
        analytics.track("onb_step_skipped", mapOf("step" to "goals"))
        val usual = OnboardingChange(step = OnboardingStep.Plan.key, goals = listOf(Goal.StopBlundering.key), dailyMinutes = 10)
        save(usual, afterGoals, OnboardingWork.Skipping)
    }

    // Plan

    private suspend fun enteredPlan() {
        mutable.update { it.copy(planProblem = null) }
        if (now.isMember) {
            mutable.update { it.copy(step = OnboardingStep.Done) }
            return finish()
        }
        followPurchase()
        if (now.step == OnboardingStep.Plan) readOffers()
    }

    /** What is paid, or waits to be, has its page in the place of the plans: nobody is asked to buy it a second time. */
    private fun followPurchase() {
        val store = now.purchases
        if (store.activity != StoreActivity.None || now.isMember) return
        val isWaiting = store.hasUnsentPurchase || store.isWaitingForApproval
        when {
            isWaiting && now.step in setOf(OnboardingStep.Plan, OnboardingStep.Activating) ->
                waitFor(if (store.hasUnsentPurchase) Waiting.Server else Waiting.Approval)
            // It was declined, or given back.
            !isWaiting && now.step == OnboardingStep.Activating -> {
                mutable.update { it.copy(waiting = null) }
                show(OnboardingStep.Plan)
            }
        }
    }

    fun loadOffers() {
        viewModelScope.launch { readOffers() }
    }

    private suspend fun readOffers() {
        purchases.load()
        analytics.track("onb_plan_viewed", mapOf("plan_default" to now.plan.key, "is_trial_eligible" to (now.trialDays != null)))
    }

    fun pick(plan: StorePlan) = mutable.update { it.copy(plan = plan, planProblem = null) }

    fun buy(activity: Activity) {
        viewModelScope.launch { after(purchases.buy(activity, now.plan, PurchaseSource.Onboarding)) }
    }

    fun restore() {
        viewModelScope.launch { after(purchases.restore()) }
    }

    private fun after(answer: PurchaseAnswer) {
        mutable.update { it.copy(planProblem = null) }
        when (answer) {
            PurchaseAnswer.Active -> go(OnboardingStep.Done)
            PurchaseAnswer.BesideWeb, PurchaseAnswer.BesideStore -> {
                mutable.update { it.copy(notice = answer.message) }
                go(OnboardingStep.Done)
            }
            PurchaseAnswer.WaitingForApproval -> waitFor(Waiting.Approval)
            PurchaseAnswer.NotActivated -> waitFor(Waiting.Server)
            PurchaseAnswer.Cancelled -> Unit
            else -> mutable.update { it.copy(planProblem = answer.message) }
        }
    }

    private fun waitFor(what: Waiting) {
        mutable.update { it.copy(waiting = what) }
        if (now.step != OnboardingStep.Activating) go(OnboardingStep.Activating)
    }

    /** "Not Now": the app opens without a membership, on this phone and for this person (rulings R12 and R22). */
    fun declinePlan() {
        val ref = now.me?.user?.ref ?: return
        preferences.updateDevice { if (ref in it.planDeclinedBy) it else it.copy(planDeclinedBy = it.planDeclinedBy + ref) }
    }

    // Activating

    fun checkAgain() {
        viewModelScope.launch { askAgain() }
    }

    private suspend fun askAgain() {
        if (purchases.checkAgain() == PurchaseAnswer.Active || now.isMember) show(OnboardingStep.Done)
    }

    /** Runs while the app is on the screen: asks the server about a payment, more and more seldom. */
    suspend fun keepChecking() {
        if (now.waiting != Waiting.Server) return
        var checks = CHECKS
        while (now.step == OnboardingStep.Activating && !now.isMember) {
            delay(checks.first())
            if (checks.size > 1) checks = checks.drop(1)
            askAgain()
        }
    }

    // Done

    private suspend fun finish() {
        if (now.canLeave) return
        if (now.isMember) {
            for (wait in listOf(Duration.ZERO) + RETRIES) {
                delay(wait)
                try {
                    completed = api.send(MeApi.saveOnboarding(OnboardingChange(timeZone = phoneZone, complete = true))).data.onboarding
                    break
                } catch (e: ApiException) {
                    if (e.error.code == ApiErrorCode.CONFLICT) {
                        // The server knows of no membership: the phone's copy was old.
                        session.refresh()
                        mutable.update { it.copy(step = OnboardingStep.Plan) }
                        return readOffers()
                    }
                    if (!e.error.isWorthAnotherTry) break
                }
            }
        }
        mutable.update { it.copy(canLeave = true) }
    }

    /** Opens the app, and [route] in it. */
    fun leave(navigator: Navigator, route: AppRoute? = null) {
        analytics.track("onb_done_cta_clicked", mapOf("cta" to if (route == null) "home" else "first_position"))
        // The gate is still closed: the navigator opens the route as soon as it is not.
        route?.let(navigator::push)
        val done = completed
        // Without an answer the server hears of it later (`SetupFinisher`).
        if (done == null) declinePlan() else session.update { it.copy(onboarding = done, user = it.user.copy(onboarded = true)) }
    }

    // The import

    /** Follows the import while its card is on the screen. */
    suspend fun watchImport() {
        if (now.linked.isEmpty()) return
        var count = 0
        while (true) {
            answerOf(LinkedAccountsApi.imports())?.let { status ->
                val left = measure(status.runs.firstOrNull())
                mutable.update { it.copy(imports = status, importSecondsLeft = left) }
                if (ImportCard.isSettled(status)) return
            }
            delay(if (++count <= 10) 3.seconds else 10.seconds)
        }
    }

    private fun measure(run: ImportRun?): Double? {
        val total = run?.total
        if (run == null || total == null || run.phase != ImportPhase.Saving || total <= run.imported) {
            importStart = null
            return null
        }
        val start = importStart?.takeIf { it.first == run.ref } ?: Triple(run.ref, clock(), run.imported).also { importStart = it }
        val seconds = (clock() - start.second) / 1_000.0
        val stored = run.imported - start.third
        return if (stored > 0 && seconds > 0) (total - run.imported) * seconds / stored else null
    }

    fun retryImport(ref: String) {
        if (now.isRetryingImport) return
        mutable.update { it.copy(isRetryingImport = true) }
        viewModelScope.launch {
            try {
                val run = api.send(LinkedAccountsApi.retryImport(ref)).data.run
                mutable.update { it.copy(imports = ImportOverview(listOf(run)), isRetryingImport = false) }
            } catch (e: ApiException) {
                val isTooSoon = e.error.code == ApiErrorCode.RATE_LIMITED
                val notice = if (isTooSoon) "One retry at a time. Try again in half a minute." else "Couldn’t retry the import. Try again."
                mutable.update { it.copy(notice = notice, isRetryingImport = false) }
            }
        }
    }

    // Saving

    /** Goes on as soon as the server has the answer, or after a moment: the save goes on by itself. */
    private fun save(change: OnboardingChange, next: OnboardingStep, work: OnboardingWork = OnboardingWork.Saving) {
        if (now.work != null) return
        // Not a child of this screen: what was answered is saved also when the person leaves at once.
        val saving = scope.launch(Dispatchers.Main.immediate) { persist(change) }
        doing(work) {
            withTimeoutOrNull(PATIENCE) { saving.join() }
            mutable.update { it.copy(work = null) }
            go(next)
        }
    }

    private suspend fun persist(change: OnboardingChange) {
        val person = session.state.value.me?.user?.ref ?: return
        // What an earlier step could not save goes along; the newer answers win.
        val all = change.copy(timeZone = phoneZone).over(unsaved)
        unsaved = all
        for (wait in listOf(Duration.ZERO) + RETRIES) {
            delay(wait)
            // This goes on after a sign-out: the answers of one person never reach the account of the next one.
            if (session.state.value.me?.user?.ref != person) return
            try {
                val answer = api.send(MeApi.saveOnboarding(all)).data
                if (unsaved == all) unsaved = null
                return session.update { me ->
                    if (me.user.ref != person) return@update me
                    me.copy(
                        onboarding = if (answer.onboarding.done) me.onboarding else answer.onboarding,
                        user = me.user.copy(timeZone = answer.timeZone),
                    )
                }
            } catch (e: ApiException) {
                if (!e.error.isWorthAnotherTry) break
            }
        }
        if (session.state.value.me?.user?.ref == person) mutable.update { it.copy(notice = "Couldn’t save. We’ll retry.") }
    }

    private fun doing(kind: OnboardingWork, work: suspend () -> Unit) {
        if (now.work != null) return
        mutable.update { it.copy(work = kind) }
        viewModelScope.launch {
            try {
                work()
            } finally {
                mutable.update { if (it.work == kind) it.copy(work = null) else it }
            }
        }
    }

    /** For answers that only make the screen richer. */
    private suspend fun <T> answerOf(request: ApiRequest<T>): T? = try {
        api.send(request).data
    } catch (_: ApiException) {
        null
    }

    internal companion object {
        val MINUTES = listOf(5, 10, 20)
        const val LINKED_ELSEWHERE = "This Chess.com account is linked to another ReplayChess account. Sign in with that account, or contact us."
        const val NO_SERVER = "Couldn’t reach the server. Check your connection and try again."
        private const val WRONG_FORMAT = "Chess.com usernames are 3–25 letters, digits, - or _."
        private const val TOO_MANY = "Too many attempts. Wait a minute, then try again."
        private const val SELF = "self"
        private const val USUAL_LIMIT = 60

        /** How long a tap waits for the server, and when a failed save is tried again. */
        private val PATIENCE = 1_500.milliseconds
        private val RETRIES = listOf(1.seconds, 3.seconds, 9.seconds)
        private val CHECKS = listOf(2, 4, 8, 16, 30).map { it.seconds }

        private const val KEY_VERIFIER = "lichess.verifier"
        private const val KEY_STATE = "lichess.state"
        private const val KEY_ASKED_AT = "lichess.askedAt"

        /** Lichess forgets a request after ten minutes. */
        private const val LICHESS_VALID = 600_000L

        private val toLevel = OnboardingChange(step = OnboardingStep.Level.key)

        /** The server takes names of places only, not "GMT+05:30". */
        private val phoneZone: String? get() = ZoneId.systemDefault().id.takeIf { '/' in it || it == "UTC" }

        private val ApiError.isWorthAnotherTry: Boolean
            get() = isConnectionProblem || status >= 500 || code == ApiErrorCode.RATE_LIMITED || code == ApiErrorCode.IN_FLIGHT
    }
}

/** This change, and from [older] what this one does not say. */
internal fun OnboardingChange.over(older: OnboardingChange?): OnboardingChange = if (older == null) this else OnboardingChange(
    step = step ?: older.step,
    ratingBand = ratingBand ?: older.ratingBand,
    ratingBandSource = ratingBandSource ?: older.ratingBandSource,
    initialRating = initialRating ?: older.initialRating,
    goals = goals ?: older.goals,
    dailyMinutes = dailyMinutes ?: older.dailyMinutes,
    timeZone = timeZone ?: older.timeZone,
    complete = complete ?: older.complete,
)
