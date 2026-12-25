package tech.playchess.replaychess.feature.settings

import androidx.compose.runtime.Composable
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import tech.playchess.replaychess.core.data.nav.FeatureScreens
import tech.playchess.replaychess.core.data.nav.ScreenRegistry
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.feature.settings.list.SettingsScreen
import tech.playchess.replaychess.feature.settings.look.AppearanceSettings
import tech.playchess.replaychess.feature.settings.look.BoardSettings
import tech.playchess.replaychess.feature.settings.look.PieceSettings
import tech.playchess.replaychess.feature.settings.look.SoundSettings
import javax.inject.Inject

/** The settings and what belongs to them: account, connected accounts, help, contact and the legal pages. */
internal class SettingsScreens @Inject constructor() : FeatureScreens {
    override fun register(registry: ScreenRegistry) = with(registry) {
        screen<AppRoute.Settings> { SettingsScreen() }
        // The page of the membership belongs to the feature that sells it.
        for (section in SettingsSection.entries - SettingsSection.Membership) settings(section) { SettingsSectionPage(section) }
    }
}

/** One page of the settings: a screen of its own on a phone, the right half on a wide tablet. */
@Composable
internal fun SettingsSectionPage(section: SettingsSection) = when (section) {
    SettingsSection.Board -> BoardSettings()
    SettingsSection.Pieces -> PieceSettings()
    SettingsSection.Sounds -> SoundSettings()
    SettingsSection.Appearance -> AppearanceSettings()
    SettingsSection.Training, SettingsSection.Notifications, SettingsSection.Account, SettingsSection.Connected -> Unit
    SettingsSection.Membership -> Unit
}

@Module
@InstallIn(SingletonComponent::class)
internal interface SettingsModule {
    @Binds
    @IntoSet
    fun screens(screens: SettingsScreens): FeatureScreens
}
