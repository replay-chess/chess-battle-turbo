package tech.playchess.replaychess.feature.auth.onboarding

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import tech.playchess.replaychess.core.data.model.LichessExchange
import tech.playchess.replaychess.core.data.model.LinkContext
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.service.LichessReturn
import java.security.MessageDigest
import java.security.SecureRandom
import javax.inject.Inject

/** Shows the page of Lichess. The answer comes back to the app as a link (`LichessReturns`). */
internal interface LichessGateway {
    /** False: this phone has no browser. */
    fun open(context: Context, address: String): Boolean
}

/** The person's own browser, above the app: it has the Lichess login that is there already. */
internal class LichessInBrowser @Inject constructor() : LichessGateway {
    override fun open(context: Context, address: String): Boolean = try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, address.toUri())
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}

internal enum class LichessFailure(val message: String) {
    /** Lichess came back without permission. */
    Denied("Access wasn’t approved on Lichess. Try again, or skip."),

    /** The answer does not belong to this request. */
    Stale("The Lichess sign-in expired, so nothing was linked. Try again."),
    Unreachable("Lichess didn’t answer. Try again."),
    NoBrowser("This phone has no browser to open Lichess with."),
}

/**
 * One request for read-only access (OAuth with PKCE, no scope) and the check of its answer. Our server turns the code into a
 * link (ruling R8): the app never sees a Lichess token.
 */
internal data class LichessRequest(val verifier: String, val state: String) {
    fun address(isProduction: Boolean): String = Uri.Builder().scheme("https").authority("lichess.org").path("oauth")
        .appendQueryParameter("response_type", "code")
        .appendQueryParameter("client_id", if (isProduction) "playchess.tech" else "replay-chess-dev")
        .appendQueryParameter("redirect_uri", REDIRECT)
        .appendQueryParameter("code_challenge_method", "S256")
        .appendQueryParameter("code_challenge", challenge(verifier))
        .appendQueryParameter("state", state)
        .build().toString()

    /** What our server needs. Null: see [failureOf]. */
    fun exchange(answer: LichessReturn): LichessExchange? =
        answer.code?.takeIf { failureOf(answer) == null }?.let { LichessExchange(it, verifier, REDIRECT, LinkContext.Onboarding) }

    fun failureOf(answer: LichessReturn): LichessFailure? = when {
        answer.state != state -> LichessFailure.Stale
        answer.code.isNullOrEmpty() -> LichessFailure.Denied
        else -> null
    }

    companion object {
        /** One of the addresses that the server accepts. */
        const val REDIRECT = RouteParser.APP_ID_SCHEME + ":/lichess"

        fun random(): LichessRequest = LichessRequest(random(48), random(24))

        fun challenge(verifier: String): String = encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

        private fun random(bytes: Int): String = encode(ByteArray(bytes).also(SecureRandom()::nextBytes))

        private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    }
}
