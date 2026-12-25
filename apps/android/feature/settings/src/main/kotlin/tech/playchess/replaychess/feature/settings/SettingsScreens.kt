package tech.playchess.replaychess.feature.settings

import androidx.compose.runtime.Composable
import dagger.Binds
import dagger.BindsOptionalOf
import dagger.Lazy
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.feature.settings.account.AccountSecurity
import tech.playchess.replaychess.feature.settings.account.AccountSettings
import tech.playchess.replaychess.feature.settings.account.ClerkAccountSecurity
import tech.playchess.replaychess.feature.settings.account.ExportDownload
import tech.playchess.replaychess.feature.settings.account.ExportSaver
import tech.playchess.replaychess.feature.settings.connected.ConnectedAccounts
import tech.playchess.replaychess.feature.settings.connected.LichessInBrowser
import tech.playchess.replaychess.feature.settings.connected.LichessPage
import tech.playchess.replaychess.feature.settings.legal.LegalScreen
import tech.playchess.replaychess.feature.settings.list.SettingsScreen
import tech.playchess.replaychess.feature.settings.look.AppearanceSettings
import tech.playchess.replaychess.feature.settings.look.BoardSettings
import tech.playchess.replaychess.feature.settings.look.PieceSettings
import tech.playchess.replaychess.feature.settings.look.SoundSettings
import tech.playchess.replaychess.feature.settings.notifications.NotificationSettings
import tech.playchess.replaychess.feature.settings.support.BlockedPlayersScreen
import tech.playchess.replaychess.feature.settings.support.ContactScreen
import tech.playchess.replaychess.feature.settings.support.HelpScreen
import tech.playchess.replaychess.feature.settings.support.HowWeGradeScreen
import tech.playchess.replaychess.feature.settings.training.TrainingSettings
import java.util.Optional
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.jvm.optionals.getOrNull

/** The settings and what belongs to them: account, connected accounts, help, contact and the legal pages. */
internal class SettingsScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Settings> { SettingsScreen() }
        // The page of the membership belongs to the feature that sells it.
        for (section in SettingsSection.entries - SettingsSection.Membership) settings(section) { SettingsSectionPage(section) }
        screen<AppRoute.BlockedPlayers> { BlockedPlayersScreen() }
        screen<AppRoute.Help> { HelpScreen(it.anchor) }
        screen<AppRoute.Contact> { ContactScreen(it) }
        screen<AppRoute.HowWeGrade> { HowWeGradeScreen() }
        screen<AppRoute.Legal> { LegalScreen(it.document) }
    }
}

/** One page of the settings: a screen of its own on a phone, the right half on a wide tablet. */
@Composable
internal fun SettingsSectionPage(section: SettingsSection) = when (section) {
    SettingsSection.Board -> BoardSettings()
    SettingsSection.Pieces -> PieceSettings()
    SettingsSection.Sounds -> SoundSettings()
    SettingsSection.Appearance -> AppearanceSettings()
    SettingsSection.Connected -> ConnectedAccounts()
    SettingsSection.Account -> AccountSettings()
    SettingsSection.Training -> TrainingSettings()
    SettingsSection.Notifications -> NotificationSettings()
    SettingsSection.Membership -> Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface SettingsModule {
    @Binds
    @IntoSet
    fun screens(screens: SettingsScreens): FeatureScreens

    @BindsOptionalOf
    fun doubles(): SettingsDoubles

    companion object {
        @Provides
        fun lichess(doubles: Optional<SettingsDoubles>, browser: Lazy<LichessInBrowser>): LichessPage =
            doubles.getOrNull()?.lichess ?: browser.get()

        /** One for the app: it remembers which address waits for its code. */
        @Provides
        @Singleton
        fun security(doubles: Optional<SettingsDoubles>, clerk: Lazy<ClerkAccountSecurity>): AccountSecurity =
            doubles.getOrNull()?.security ?: clerk.get()

        @Provides
        fun exports(doubles: Optional<SettingsDoubles>, download: Lazy<ExportDownload>): ExportSaver =
            doubles.getOrNull()?.exports ?: download.get()
    }
}
