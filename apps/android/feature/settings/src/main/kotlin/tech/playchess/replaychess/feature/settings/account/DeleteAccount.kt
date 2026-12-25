package tech.playchess.replaychess.feature.settings.account

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.api.AccountApi
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.model.DeletionMembership
import tech.playchess.replaychess.core.data.model.DeletionPreview
import tech.playchess.replaychess.core.data.model.MembershipManager
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.StepUp
import tech.playchess.replaychess.core.data.service.StepUpCancelled
import tech.playchess.replaychess.core.data.service.confirmed
import tech.playchess.replaychess.feature.settings.support.SUPPORT_EMAIL
import tech.playchess.replaychess.feature.settings.ui.Words

/**
 * The end of an account (`11` section 8.5, compliance S6 and S7): what goes, what stays with a store, a typed confirmation, and a
 * fresh proof that it is the person.
 */
@Stable
internal class DeleteAccount(
    private val scope: CoroutineScope,
    private val api: ApiClient,
    private val session: SessionStore,
    private val stepUp: StepUp,
) : AccountSheet {
    sealed interface State {
        data object Loading : State
        data object Unavailable : State
        data class Ready(val preview: DeletionPreview) : State

        /** [email]: where the confirmation went, masked. */
        data class Deleted(val email: String) : State
    }

    var state by mutableStateOf<State>(State.Loading)
        private set
    override var isBusy by mutableStateOf(false)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    val typed = TextFieldState()

    init {
        load()
    }

    private val preview: DeletionPreview? get() = (state as? State.Ready)?.preview

    /** The server deletes only for a typed username, so an account without one has to get one first. */
    val needsUsername: Boolean get() = preview?.username?.isEmpty() == true

    val matches: Boolean get() = typed.text.isNotEmpty() && typed.text.contentEquals(preview?.username)

    fun load() {
        state = State.Loading
        scope.launch { reload() }
    }

    private suspend fun reload() {
        state = try {
            State.Ready(api.send(AccountApi.deletionPreview()).data)
        } catch (_: ApiException) {
            State.Unavailable
        }
    }

    fun delete() {
        val name = preview?.username ?: return
        if (!matches || isBusy) return
        isBusy = true
        problem = null
        scope.launch {
            try {
                val answer = stepUp.confirmed("delete your account") { api.send(AccountApi.delete(name)) }.data
                state = State.Deleted(answer.emailMasked)
                delay(FAREWELL_MILLIS)
                session.signOut()
            } catch (e: StepUpCancelled) {
                problem = e.message
            } catch (e: ApiException) {
                when {
                    // Something changed since the page was opened: a game began, or the name is another one.
                    e.error.code == ApiErrorCode.CONFLICT || e.error.code == ApiErrorCode.VALIDATION_FAILED || e.error.reason == "confirm_mismatch" -> {
                        typed.clearText()
                        reload()
                        // What stands in the way is on the sheet now.
                        if (preview?.blockers.isNullOrEmpty()) problem = "Nothing was deleted. Check the details above, then type your username again."
                    }
                    e.error.code == ApiErrorCode.OFFLINE -> problem = "You are offline, so nothing was deleted. Try again when you have a connection."
                    // It was sent, and the answer was lost.
                    e.error.isConnectionProblem -> problem = "The connection was lost, so we don’t know whether your account was deleted. Try again."
                    e.error.code == ApiErrorCode.RATE_LIMITED -> problem = "Too many tries. Wait a while, then try again. Nothing was deleted."
                    else -> problem = "Something went wrong and nothing was deleted. Try again, or contact support."
                }
            } finally {
                isBusy = false
            }
        }
    }

    /** What happens to a membership. [store]: who bills it. Only the person can end it there. */
    data class MembershipNote(val title: String, val text: String, val store: MembershipManager?)

    companion object {
        /** How long the last words stay before the sign-in screen comes. */
        const val FAREWELL_MILLIS = 2_000L

        fun losses(preview: DeletionPreview): List<String> = listOf(
            "${Words.count(preview.counts.games, "game")} and their coach reviews",
            "${Words.count(preview.counts.mistakes, "position")} in your Mistake Bank and your weakness profile",
            "Links to Chess.com and Lichess (your accounts there are untouched)",
        )

        /** The server cannot end a membership that a store bills. */
        fun membership(membership: DeletionMembership): MembershipNote? {
            val store = when (membership.managedBy) {
                MembershipManager.GooglePlay -> "Google Play"
                MembershipManager.AppStore -> "the App Store"
                else -> null
            }
            return when {
                !membership.active && !membership.inTrial -> null
                store != null -> MembershipNote(
                    "Your membership is billed by $store.", "Deleting your account does not cancel it. Cancel it there first.", membership.managedBy,
                )
                membership.inTrial -> MembershipNote("Your trial ends now", "You won’t be charged.", null)
                else -> MembershipNote(
                    "Your membership is active.", "Deleting cancels it now. Paid in the last 15 days? Ask $SUPPORT_EMAIL for a refund first.", null,
                )
            }
        }

        fun blocker(blocker: String): String = when (blocker) {
            "in_game" -> "Finish or resign your game first."
            "last_admin" -> "You are the last admin. Make someone else an admin first."
            "hosting_tournament" -> "You host an upcoming tournament. Cancel it or hand it over first."
            else -> "Your account can’t be deleted right now. Contact support and we will do it."
        }
    }
}
