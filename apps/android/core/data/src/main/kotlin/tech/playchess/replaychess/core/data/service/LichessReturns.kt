package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.route.WebAddress

/** What Lichess sent back with the browser (`11` section 4.3). [state] must equal the one the app made. */
data class LichessReturn(val code: String?, val state: String?, val error: String?)

/**
 * The browser comes back from Lichess with a link to the app. The activity puts it here, and the screen that started the
 * linking collects it and calls [consume]. It is never logged: the code links an account.
 */
class LichessReturns(siteOrigin: String) {
    private val webReturn = siteOrigin.trimEnd('/') + "/native/lichess"
    private val appReturn = RouteParser.APP_ID_SCHEME + ":/lichess"
    private val current = MutableStateFlow<LichessReturn?>(null)

    /** The last return that nobody has consumed. */
    val pending: StateFlow<LichessReturn?> = current.asStateFlow()

    /** True when [link] is such a return: then it is no screen to open. */
    fun offer(link: String): Boolean {
        if (link.substringBefore('?').substringBefore('#') !in setOf(webReturn, appReturn)) return false
        val query = link.substringAfter('?', "").substringBefore('#')
        val at = WebAddress.parse("/lichess?$query")
        current.value = LichessReturn(at["code"], at["state"], at["error"])
        return true
    }

    fun consume() {
        current.value = null
    }
}
