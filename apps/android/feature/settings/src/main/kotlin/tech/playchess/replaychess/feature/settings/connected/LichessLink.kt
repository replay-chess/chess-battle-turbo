package tech.playchess.replaychess.feature.settings.connected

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
internal fun interface LichessPage {
    /** False: this phone has no browser. */
    fun open(context: Context, address: String): Boolean
}

/** The person's own browser, above the app: it has the Lichess login that is there already. */
internal class LichessInBrowser @Inject constructor() : LichessPage {
    override fun open(context: Context, address: String): Boolean = try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, address.toUri())
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}

/**
 * One request for read-only access (OAuth with PKCE, no scope) and the check of its answer. Our server turns the code into a
 * link (ruling R8): the app never sees a Lichess token.
 */
internal data class LichessLink(val verifier: String, val state: String) {
    fun address(isProduction: Boolean): String = Uri.Builder().scheme("https").authority("lichess.org").path("oauth")
        .appendQueryParameter("response_type", "code")
        .appendQueryParameter("client_id", if (isProduction) "playchess.tech" else "replay-chess-dev")
        .appendQueryParameter("redirect_uri", REDIRECT)
        .appendQueryParameter("code_challenge_method", "S256")
        .appendQueryParameter("code_challenge", challenge(verifier))
        .appendQueryParameter("state", state)
        .build().toString()

    /** What our server needs, or null when the answer has no permission or belongs to another request. */
    fun exchange(answer: LichessReturn): LichessExchange? =
        answer.code?.takeIf { it.isNotEmpty() && belongs(answer) }?.let { LichessExchange(it, verifier, REDIRECT, LinkContext.Settings) }

    fun belongs(answer: LichessReturn): Boolean = answer.state == state

    companion object {
        /** One of the addresses that the server accepts. */
        const val REDIRECT = RouteParser.APP_ID_SCHEME + ":/lichess"

        fun random(): LichessLink = LichessLink(random(48), random(24))

        fun challenge(verifier: String): String = encode(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

        private fun random(bytes: Int): String = encode(ByteArray(bytes).also(SecureRandom()::nextBytes))

        private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    }
}
