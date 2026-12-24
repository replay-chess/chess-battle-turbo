package tech.playchess.replaychess.core.engine.di

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.engine.NativeEngineHost
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
internal interface EngineModule {
    @Binds
    @Singleton
    fun engineHost(host: NativeEngineHost): EngineHost
}
