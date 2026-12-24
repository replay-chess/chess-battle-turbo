import RCData
import RCFeatureAuth
import RCFeatureCoach
import RCFeatureGame
import RCFeatureHome
import RCFeatureLearn
import RCFeatureMembership
import RCFeaturePlay
import RCFeatureProfile
import RCFeatureReview
import RCFeatureSettings
import RCFeatureTournaments
import RCFeatureTrain
import SwiftUI

/// A route's screen: the shell's own, or the one of its feature.
struct FeatureScreens: View {
    let route: AppRoute

    var body: some View {
        switch route {
        case .account: AccountPanel()
        case .privacyChoices: PrivacyPanel()
        case .notificationPrompt: NotificationPanel()
        case .offline: OfflinePanel()
        case .maintenance: MaintenanceScreen()
        case .updateRequired: UpdateScreen()
        case .notFound(let path): NotFoundScreen(path: path)
        default: feature
        }
    }

    @ViewBuilder private var feature: some View {
        switch route.traits.feature {
        case .auth: AuthFeature.screen(for: route)
        case .home: HomeFeature.screen(for: route)
        case .play: PlayFeature.screen(for: route)
        case .game: GameFeature.screen(for: route)
        case .train: TrainFeature.screen(for: route)
        case .review: ReviewFeature.screen(for: route)
        case .coach: CoachFeature.screen(for: route)
        case .learn: LearnFeature.screen(for: route)
        case .profile: ProfileFeature.screen(for: route)
        case .settings: SettingsFeature.screen(for: route)
        case .tournaments: TournamentsFeature.screen(for: route)
        case .membership: MembershipFeature.screen(for: route)
        }
    }

    static func launch(_ services: AppServices) {
        AuthFeature.launch(services)
        HomeFeature.launch(services)
        PlayFeature.launch(services)
        GameFeature.launch(services)
        TrainFeature.launch(services)
        ReviewFeature.launch(services)
        CoachFeature.launch(services)
        LearnFeature.launch(services)
        ProfileFeature.launch(services)
        SettingsFeature.launch(services)
        TournamentsFeature.launch(services)
        MembershipFeature.launch(services)
    }
}
