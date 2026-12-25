package tech.playchess.replaychess.launch

import android.content.Context
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import tech.playchess.replaychess.core.data.auth.AuthProvider
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.feedback.AppHaptics

/**
 * The services of the running app, for tests on a phone (`src/androidTest`). An entry point has to be compiled with the app;
 * one in the tests would not be part of it.
 */
@EntryPoint
@InstallIn(SingletonComponent::class)
interface DebugParts {
    fun services(): AppServices

    fun auth(): AuthProvider

    fun haptics(): AppHaptics

    fun options(): LaunchOptions

    companion object {
        fun of(context: Context): DebugParts = EntryPointAccessors.fromApplication(context, DebugParts::class.java)
    }
}
