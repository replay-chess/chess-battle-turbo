package tech.playchess.replaychess.core.data.di

import javax.inject.Qualifier

/** The `CoroutineScope` that lives as long as the process: for work that a closed screen must not stop. */
@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class AppScope

/** The `Context` whose folders hold the data of the app. */
@Qualifier
@Retention(AnnotationRetention.BINARY)
internal annotation class Storage
