package tech.playchess.replaychess.feature.settings.account

import com.clerk.api.Clerk
import com.clerk.api.emailaddress.EmailAddress
import com.clerk.api.emailaddress.delete
import com.clerk.api.emailaddress.sendCode
import com.clerk.api.emailaddress.verifyCode
import com.clerk.api.network.model.error.ClerkErrorResponse
import com.clerk.api.network.model.verification.Verification
import com.clerk.api.network.serialization.ClerkResult
import com.clerk.api.user.User
import com.clerk.api.user.createEmailAddress
import com.clerk.api.user.reload
import com.clerk.api.user.update
import com.clerk.api.user.updatePassword
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import tech.playchess.replaychess.core.data.di.AppScope
import java.io.IOException
import javax.inject.Inject

/** [AccountSecurity] with the Clerk session of the signed-in person. */
internal class ClerkAccountSecurity @Inject constructor(@AppScope scope: CoroutineScope) : AccountSecurity {
    /** The address that waits for its code. */
    private var newAddress: EmailAddress? = null

    override val methods: StateFlow<SignInMethods> =
        Clerk.userFlow.map { methodsOf(it) }.stateIn(scope, SharingStarted.WhileSubscribed(), methodsOf(Clerk.user))

    private fun methodsOf(user: User?): SignInMethods {
        if (user == null) return SignInMethods()
        return SignInMethods(
            email = user.emailAddresses.orEmpty().firstOrNull { it.id == user.primaryEmailAddressId }?.emailAddress,
            hasPassword = user.passwordEnabled,
            providers = user.externalAccounts.orEmpty().filter { it.verification?.status == Verification.Status.VERIFIED }.mapNotNull { account ->
                val name = when (account.provider.removePrefix("oauth_")) {
                    "google" -> "Google"
                    "apple" -> "Apple"
                    else -> return@mapNotNull null
                }
                SignInMethods.Provider(name, account.emailAddress)
            },
        )
    }

    private val user: User get() = Clerk.user ?: throw SecurityProblem(SecurityFailure.Other)

    override suspend fun startEmailChange(email: String) {
        // An address that an earlier try left behind is used again: Clerk refuses a second one.
        val left = user.emailAddresses.orEmpty().firstOrNull { it.emailAddress.equals(email, ignoreCase = true) }
        val address = left ?: user.createEmailAddress(email).get()
        newAddress = address
        val _ = address.sendCode().get()
    }

    override suspend fun resendEmailCode() {
        val address = newAddress ?: throw SecurityProblem(SecurityFailure.Other)
        val _ = address.sendCode().get()
    }

    override suspend fun confirmEmailChange(code: String) {
        val address = newAddress ?: throw SecurityProblem(SecurityFailure.Other)
        val old = user.primaryEmailAddressId
        // A second try after the address was already confirmed goes on with the next step.
        val known = user.emailAddresses.orEmpty().firstOrNull { it.id == address.id }
        if (known?.verification?.status != Verification.Status.VERIFIED) {
            val _ = address.verifyCode(code).get()
        }
        val _ = user.update(User.UpdateParams(primaryEmailAddressId = address.id)).get()
        // The old address may stay when this fails: it only stops being a way to sign in when it works.
        if (old != null && old != address.id) {
            val _ = user.emailAddresses.orEmpty().firstOrNull { it.id == old }?.delete()
        }
        val _ = user.reload()
        newAddress = null
    }

    override suspend fun savePassword(current: String?, new: String) {
        val _ = user.updatePassword(User.UpdatePasswordParams(currentPassword = current, newPassword = new, signOutOfOtherSessions = true)).get()
        val _ = user.reload()
    }

    private fun <T : Any> ClerkResult<T, ClerkErrorResponse>.get(): T = when (this) {
        is ClerkResult.Success -> value
        is ClerkResult.Failure -> {
            val code = error?.errors?.firstOrNull()?.code
            throw SecurityProblem(if (code == null && throwable is IOException) SecurityFailure.Offline else SecurityFailure.of(code), throwable)
        }
    }
}
