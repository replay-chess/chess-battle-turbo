import Observation
import RCData
import RCDesign
import SwiftUI

/// The paywall and the membership screen (docs/native/analysis/02 §8, §9).
///
/// Routes: .membership, .paywall.
public enum MembershipFeature: FeatureModule {
    public static func screen(for route: AppRoute) -> some View {
        switch route {
        case .paywall(let reason, let context): PaywallScreen(reason: reason, context: context)
        default: MembershipScreen()
        }
    }

    public static func launch(_ services: AppServices) {
        services.purchases.start()
        SetupFinisher(services).follow()
    }
}

/// Somebody who said "Not Now" in the set-up and became a member later has finished it: the server hears of it, so that no
/// other device asks again.
@MainActor
final class SetupFinisher {
    private let services: AppServices
    private var sent: String?

    init(_ services: AppServices) { self.services = services }

    func follow() {
        withObservationTracking {
            _ = services.session.me
            _ = services.prefs.device.planDeclinedBy
        } onChange: {
            Task { @MainActor in self.follow() }
        }
        guard let me = services.session.me, me.entitlement.entitled, me.onboarding?.done == false, me.onboarding?.step == .plan || me.onboarding?.step == .activating,
            services.prefs.device.planDeclinedBy.contains(me.user.ref), sent != me.user.ref
        else { return }
        sent = me.user.ref
        Task {
            guard let saved = try? await services.api.value(.updateOnboarding(OnboardingPatch(complete: true))), services.session.me?.user.ref == me.user.ref,
                saved.onboarding.done
            else { return }
            services.session.update {
                $0.onboarding = saved.onboarding
                $0.user.onboarded = true
            }
        }
    }
}
