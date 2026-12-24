package tech.playchess.replaychess.core.data.fixture

import android.content.Context
import kotlinx.coroutines.flow.StateFlow
import okhttp3.Interceptor
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.purchase.StoreClient

/**
 * Stands in for Clerk and for the server while `LaunchOptions.fixtures` names a scenario of `packages/native-fixtures`. The
 * rest of the app does not know. Only the debug build has an implementation and the files.
 */
internal interface FixtureWorld {
    val auth: AuthProvider

    /** Answers every call from a file. */
    val server: Interceptor

    /** Whether the phone of the scenario has a network. */
    val online: StateFlow<Boolean>

    /** Google Play of the scenario. */
    val store: StoreClient

    /** Where the services keep their files, so that a scenario starts empty and leaves the data of a real account alone. */
    val storage: Context
}
