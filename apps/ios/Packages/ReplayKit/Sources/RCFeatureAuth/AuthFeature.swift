import RCData
import RCDesign
import SwiftUI

/// Sign-in, sign-up, password reset and onboarding (docs/native/analysis/02, 11 §3).
///
/// Routes: .signIn, .signUp, .resetPassword, .onboarding.
public enum AuthFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        default: UnbuiltScreen(route.name)
        }
    }
}
