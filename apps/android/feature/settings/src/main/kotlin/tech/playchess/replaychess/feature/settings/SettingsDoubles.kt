package tech.playchess.replaychess.feature.settings

import tech.playchess.replaychess.feature.settings.account.AccountSecurity
import tech.playchess.replaychess.feature.settings.account.ExportSaver
import tech.playchess.replaychess.feature.settings.connected.LichessPage

/** Stands in for the services of others in fixture mode, where nothing may leave the phone. Null: use the real one. */
internal interface SettingsDoubles {
    val lichess: LichessPage?
    val security: AccountSecurity?
    val exports: ExportSaver?
}
