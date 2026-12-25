package tech.playchess.replaychess.feature.tournaments.support

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CoroutineScope

/** Runs [work] while the screen is there, and again from its beginning when the screen comes back. */
@Composable
internal fun WhileShown(key: Any, work: suspend CoroutineScope.() -> Unit) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(key, owner) { owner.repeatOnLifecycle(Lifecycle.State.STARTED, work) }
}

/** Milliseconds until the next full second of the clock that says [now]. */
internal fun untilNextSecond(now: Long): Long = 1_000L - now.mod(1_000L)
