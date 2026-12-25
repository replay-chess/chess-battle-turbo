package tech.playchess.replaychess.feature.game.model

import dagger.Lazy
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.service.AppConfig
import tech.playchess.replaychess.core.data.service.DeviceGames
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SoundPlayer
import tech.playchess.replaychess.core.realtime.game.LiveGames
import tech.playchess.replaychess.core.realtime.game.RunningGames
import tech.playchess.replaychess.feature.game.bot.BotGames
import javax.inject.Inject

/** What an open game uses of the app. */
internal class GameServices @Inject constructor(
    val api: ApiClient,
    val session: SessionStore,
    val prefs: PreferencesStore,
    val realtime: Realtime,
    val clock: ServerClock,
    val sounds: SoundPlayer,
    val haptics: Haptics,
    val live: Lazy<LiveGames>,
    val bots: BotGames,
    val deviceGames: DeviceGames,
    val running: Lazy<RunningGames>,
    val config: AppConfig,
)
