package tech.playchess.replaychess.core.data.service

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop

/**
 * Runs [action] when the phone has a connection again, so that nobody has to press "Try Again" after a tunnel. Put it into
 * the state that needs it (the error page, the banner over old data): it is gone when that state is.
 */
@Composable
fun OnReconnect(action: () -> Unit) {
    val online = LocalAppServices.current.system.online
    val latest by rememberUpdatedState(action)
    LaunchedEffect(online) {
        online.drop(1).collectLatest { isOnline ->
            if (!isOnline) return@collectLatest
            // A network that has just come up cannot look up names yet.
            delay(SETTLE_MILLIS)
            latest()
        }
    }
}

private const val SETTLE_MILLIS = 1_000L
