package tech.playchess.replaychess.feature.settings

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.plus

/**
 * For what the person has decided, such as a switch or a link that is cut: it goes on when the page is left before the server has
 * answered. The receiver is the scope of the app.
 */
internal fun CoroutineScope.lasting(): CoroutineScope = this + Dispatchers.Main.immediate
