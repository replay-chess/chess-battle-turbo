package tech.playchess.replaychess.feature.play.support

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import tech.playchess.replaychess.core.data.service.LocalAppServices

/** The server's time, a new value every second while the screen is there. */
@Composable
internal fun rememberServerNow(isTicking: Boolean = true): Long {
    val clock = LocalAppServices.current.clock
    val owner = LocalLifecycleOwner.current
    val now by produceState(clock.nowMillis(), isTicking, owner) {
        value = clock.nowMillis()
        if (!isTicking) return@produceState
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                value = clock.nowMillis()
                delay(SECOND - value.mod(SECOND))
            }
        }
    }
    return now
}

private const val SECOND = 1_000L
