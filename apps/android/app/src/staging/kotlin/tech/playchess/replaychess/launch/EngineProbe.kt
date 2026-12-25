package tech.playchess.replaychess.launch

import android.content.Intent
import android.util.Log
import dagger.Binds
import dagger.Lazy
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject

/**
 * Proves that the engine survives R8, which renames everything that C cannot find by itself. Staging is shrunk like release:
 * `adb shell am start -S -n tech.playchess.app/tech.playchess.replaychess.MainActivity --ez rc_engine true`, then read the log.
 */
internal class EngineProbe @Inject constructor(
    private val engine: Lazy<EngineHost>,
    @param:AppScope private val scope: CoroutineScope,
) : LaunchHook {
    override fun read(intent: Intent): String? {
        if (intent.getBooleanExtra("rc_engine", false)) scope.launch { play() }
        return null
    }

    override fun screen(intent: Intent): AppRoute? = null

    private suspend fun play() {
        val start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        val answer = try {
            engine.get().hold().use {
                engine.get().search(EngineRequest(start, listOf("e2e4"), timeLimitMillis = 500)).first().run { "move $uci, depth $depth" }
            }
        } catch (e: EngineException) {
            "failed: ${e.message}"
        }
        Log.i("ReplayChess", "Engine probe: $answer")
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface EngineProbeModule {
    @Binds fun hook(probe: EngineProbe): LaunchHook
}
