import RCData
import RCDesign
import SwiftUI

/// Sign-in, sign-up, password reset and onboarding (docs/native/analysis/02, 11 §3).
///
/// Routes: .signIn, .signUp, .resetPassword, .onboarding.
public enum AuthFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .signUp: AuthFlowScreen(page: .signUp)
        case .resetPassword: AuthFlowScreen(page: .resetEmail)
        case .onboarding(let step): OnboardingScreen(step: step)
        default: AuthFlowScreen(page: .signIn)
        }
    }

    /// "Confirm It’s You", for `\.stepUp`. The app puts it into the environment.
    @MainActor public static let stepUp: any StepUpProviding = StepUpSheet()

    #if DEBUG
    /// The sign-in service of fixture mode; nil in the live app.
    @MainActor private(set) static var fixtureGateway: FixtureAuthGateway?

    /// The sign-in screens of fixture mode work without a network and bring back the scenario's person.
    @MainActor public static func useFixtures(_ data: FixtureData) {
        fixtureGateway = FixtureAuthGateway {
            if let ref = data.transport.person.userRef { data.auth.signIn(as: ref) }
        }
    }

    @MainActor static func gateway() -> any AuthGateway { fixtureGateway ?? ClerkAuthGateway() }
    @MainActor static func lichess() -> any LichessAsking {
        #if os(iOS)
        if fixtureGateway == nil { return LichessSheet() }
        #endif
        return FixtureLichess()
    }
    #else
    @MainActor static func gateway() -> any AuthGateway { ClerkAuthGateway() }
    @MainActor static func lichess() -> any LichessAsking { LichessSheet() }
    #endif
}
