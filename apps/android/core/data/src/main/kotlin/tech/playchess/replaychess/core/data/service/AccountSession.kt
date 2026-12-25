package tech.playchess.replaychess.core.data.service

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.auth.accountId
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.http.ApiSignal
import tech.playchess.replaychess.core.data.http.ApiSignals
import tech.playchess.replaychess.core.data.model.Badges
import tech.playchess.replaychess.core.data.model.Entitlement
import tech.playchess.replaychess.core.data.model.MeData
import javax.inject.Inject
import javax.inject.Singleton

/** [SessionStore] over the sign-in service and `GET /api/me` (`02` sections 4 and 10). */
@Singleton
internal class AccountSession @Inject constructor(
    private val api: ApiClient,
    private val auth: AuthProvider,
    signals: ApiSignals,
    private val phone: PhoneState,
    private val preferences: AccountPreferences,
    private val outbox: AccountOutbox,
    private val push: PushRegistrar,
    private val analytics: Analytics,
    private val steps: Set<@JvmSuppressWildcards SignOutStep>,
    @AppScope private val scope: CoroutineScope,
) : SessionStore, AuthTokens {
    private val mutable = MutableStateFlow<SessionState>(SessionState.Loading)
    override val state: StateFlow<SessionState> = mutable.asStateFlow()
    private val end = MutableStateFlow<SessionEnd?>(null)
    override val ended: StateFlow<SessionEnd?> = end.asStateFlow()

    /** One `/api/me` at a time. Every account gets another one: the next person must not wait for an answer to the last. */
    @Volatile
    private var loading = Mutex()
    private val leaving = Mutex()

    /** Counts the answers of `/api/me`, so callers that waited for the same one do not ask again. */
    private var loads = 0
    private var shownAccount: String? = null

    /** The account whose data may be on this phone. */
    private var here: String? = null

    /** From the beginning of a sign-out to its end: a late `/api/me` changes nothing any more. */
    private var isLeaving = false
    @Volatile
    private var keepsWork = true
    private val showing = Any()

    init {
        scope.launch { auth.user.collectLatest(::follow) }
        scope.launch {
            signals.all.collect { signal ->
                val path = when (signal) {
                    is ApiSignal.MembershipChanged -> signal.path
                    is ApiSignal.SessionRefused -> signal.path
                    else -> null
                }
                if (path != null && path != MeApi.me().path) launch { refresh() }
            }
        }
    }

    override fun forgetEnd() {
        end.value = null
    }

    override suspend fun token(forceRefresh: Boolean): String? = auth.token(forceRefresh)

    override suspend fun refresh() {
        val account = (auth.user.value as? AuthUser.Known)?.id ?: return
        load(account)
    }

    override fun update(change: (MeData) -> MeData) {
        while (true) {
            val now = mutable.value as? SessionState.SignedIn ?: return
            if (mutable.compareAndSet(now, now.copy(me = change(now.me)))) return
        }
    }

    /** `entitlement:changed` of the socket carries the new rights; `/api/me` follows for the rest. */
    fun onEntitlement(entitlement: Entitlement) = update { it.copy(entitlement = entitlement) }

    /** Counts for the shell that came over the socket. */
    fun onBadges(change: (Badges) -> Badges) = update { it.copy(badges = change(it.badges ?: Badges())) }

    override fun editBadges(change: (Badges) -> Badges) = onBadges(change)

    private suspend fun follow(user: AuthUser) {
        val account = user.accountId
        if (account == null) {
            if (user == AuthUser.None) {
                // Nobody pressed Sign Out here.
                val unasked = SessionEnd((mutable.value as? SessionState.SignedIn)?.me?.user?.ref).takeIf { here != null && keepsWork }
                shownAccount = null
                preferences.awaitLoaded(null)
                withContext(NonCancellable) { sweep() }
                synchronized(showing) {
                    end.value = unasked
                    mutable.value = SessionState.SignedOut
                }
            }
            return
        }
        end.value = null
        if (here != null && here != account) withContext(NonCancellable) { sweep() }
        here = account
        if (shownAccount != account || mutable.value !is SessionState.SignedIn) {
            // The theme and the board have to be right in the first picture.
            preferences.awaitLoaded(account)
            val saved = api.cached(MeApi.me())?.data
            shownAccount = account
            when {
                saved != null -> mutable.value = SessionState.SignedIn(saved, stale = true)
                user is AuthUser.Known -> mutable.value = SessionState.Connecting(account)
                else -> {
                    delay(LONGEST_SPLASH_MILLIS)
                    mutable.value = SessionState.Connecting(account)
                }
            }
        }
        if (user is AuthUser.Known) loadUntilDone(account)
    }

    private suspend fun loadUntilDone(account: String) {
        var tries = 0
        while (!load(account)) {
            val pause = PAUSES_MILLIS[tries.coerceAtMost(PAUSES_MILLIS.lastIndex)]
            tries++
            withTimeoutOrNull(pause) { merge(phone.online.drop(1), phone.foreground.drop(1)).first { it } }
            phone.foreground.first { it }
        }
    }

    /** False when it has to be tried again. */
    private suspend fun load(account: String): Boolean {
        val seen = loads
        return loading.withLock {
            if (loads != seen) return true
            val error = try {
                val me = api.send(MeApi.me().copy(account = account)).data
                synchronized(showing) {
                    if (auth.user.value.accountId == account && !isLeaving) {
                        loads++
                        shownAccount = account
                        mutable.value = SessionState.SignedIn(me)
                        analytics.identify(me.user.ref)
                    }
                }
                return true
            } catch (e: ApiException) {
                e.error
            }
            // 401 with a fresh token: the account was closed. The other one: Clerk has deleted the person.
            if (error.status == 401 || error.detail("kind") == "clerk_user_missing") {
                scope.launch { leave(keepWork = true) }
                return true
            }
            (mutable.value as? SessionState.Connecting)?.let { mutable.value = it.copy(error = error) }
            false
        }
    }

    /**
     * The account is gone, whatever ended the session. [leave] has done this already, but until the session was over a screen
     * could still ask for something and keep the answer or a picture. Now nothing can be kept for the account any more.
     */
    private suspend fun sweep() {
        val account = here ?: return
        steps.forEach { step { it.onSignOut() } }
        if (!keepsWork) step { outbox.clear(account) }
        step { api.clearCache() }
        step { preferences.forget(account) }
        step { push.onSignedOut() }
        here = null
        loading = Mutex()
        keepsWork = true
        synchronized(showing) { isLeaving = false }
    }

    override suspend fun signOut() {
        // Goes on when the screen that asked for it is gone.
        scope.launch { leave(keepWork = false) }.join()
    }

    /** The order of `02` section 10.1. [keepWork]: nobody asked for this, so what was not sent stays for the next sign-in. */
    private suspend fun leave(keepWork: Boolean) = leaving.withLock {
        if (auth.user.value == AuthUser.None) return@withLock
        keepsWork = keepWork
        synchronized(showing) { isLeaving = true }
        step { push.unregister() }
        if (!keepWork) {
            step { outbox.flush(LAST_FLUSH_MILLIS) }
            step { outbox.clear() }
        }
        steps.forEach { step { it.onSignOut() } }
        step { api.clearCache() }
        auth.user.value.accountId?.let { account -> step { preferences.forget(account) } }
        step { analytics.reset() }
        step(SIGN_OUT_MILLIS) { auth.signOut() }
        // The next account must find the phone empty.
        step(SIGN_OUT_MILLIS) { state.first { it == SessionState.SignedOut } }
    }

    private suspend fun step(limitMillis: Long = STEP_MILLIS, block: suspend () -> Unit) {
        try {
            withTimeoutOrNull(limitMillis) { block() }
        } catch (e: Exception) {
            // Whatever went wrong, the next step has to run.
            Log.w("ReplayChess", "Sign-out step failed: ${e.javaClass.simpleName}")
        }
    }

    private companion object {
        const val LONGEST_SPLASH_MILLIS = 4_000L
        const val LAST_FLUSH_MILLIS = 3_000L
        const val STEP_MILLIS = 3_500L
        const val SIGN_OUT_MILLIS = 10_000L
        val PAUSES_MILLIS = listOf(2_000L, 5_000L, 15_000L, 30_000L)
    }
}
