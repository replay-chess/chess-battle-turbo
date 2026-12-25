package tech.playchess.replaychess.core.realtime.fixture

import android.content.Context
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import tech.playchess.replaychess.core.data.fixture.FixtureFiles
import tech.playchess.replaychess.core.data.service.LaunchOptions
import javax.inject.Inject
import javax.inject.Singleton

/** The scripts of the scenario `LaunchOptions.fixtures`, or only the one called `LaunchOptions.socketScript`. */
@Singleton
internal class DebugFixtureSocket @Inject constructor(@ApplicationContext context: Context, options: LaunchOptions) : FixtureSocket {
    override val clock = FixtureClock(checkNotNull(options.frozenNow))
    override val transport = ScriptServer(
        // A scenario that has no files, such as `offline`, is about something else.
        scripts = SocketScript.of(checkNotNull(FixtureFiles(context).run { scenario(options.fixtures.orEmpty()) ?: scenario(MEMBER) })),
        named = options.socketScript,
        clock = clock,
        scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1)),
    )

    private companion object {
        const val MEMBER = "member-default"
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal interface DebugFixtureSocketModule {
    @Binds fun socket(socket: DebugFixtureSocket): FixtureSocket
}
