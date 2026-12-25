package tech.playchess.replaychess.feature.learn.lesson

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.service.SignOutStep

@Module
@InstallIn(SingletonComponent::class)
internal interface LessonModule {
    @Binds
    fun memories(file: LessonMemoryFile): LessonMemories

    @Binds
    @IntoSet
    fun signOut(file: LessonMemoryFile): SignOutStep
}
