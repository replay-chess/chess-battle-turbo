package tech.playchess.replaychess.feature.auth.onboarding

import android.content.Context
import androidx.core.net.toUri
import tech.playchess.replaychess.core.data.service.LichessReturns

/** Lichess in fixture mode and in tests: says yes at once, without a browser. [error]: what it says instead. */
internal class FixtureLichess(private val returns: LichessReturns, var error: String? = null) : LichessGateway {
    val opened = mutableListOf<String>()

    override fun open(context: Context, address: String): Boolean {
        opened += address
        val state = address.toUri().getQueryParameter("state")
        return returns.offer("${LichessRequest.REDIRECT}?${error?.let { "error=$it" } ?: "code=fixture"}&state=$state")
    }
}
