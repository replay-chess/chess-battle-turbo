import RCData

/// What fills the window.
enum RootScreen: Hashable {
    /// The session is being restored: the launch screen stays.
    case launching
    /// Sign in, with a way to look around first (ARCHITECTURE R24).
    case signedOut
    case onboarding(OnboardingStep?)
    case main
    /// Signed in, but nothing about the person could be loaded and nothing is stored.
    case unreachable
    case maintenance
    case updateRequired
}

extension RootScreen {
    /// Somebody's own screens are there.
    var isPerson: Bool {
        switch self {
        case .main, .onboarding: true
        case .launching, .signedOut, .unreachable, .maintenance, .updateRequired: false
        }
    }
}

struct RootInputs: Equatable {
    var session: SessionState
    var me: Me?
    var loadFailed = false
    var planDeclinedBy: Set<String> = []
    var updateRequired = false
    var closedForMaintenance = false
}

extension RootScreen {
    /// `docs/native/analysis/11` §3.2 with R22: who declined the plan on this device uses the app without a membership.
    init(_ i: RootInputs) {
        if i.updateRequired {
            self = .updateRequired
        } else if i.closedForMaintenance {
            self = .maintenance
        } else if i.session == .restoring {
            self = .launching
        } else if i.session == .signedOut {
            self = .signedOut
        } else if let me = i.me {
            let ready = me.user.onboarded || me.onboarding?.done == true || i.planDeclinedBy.contains(me.user.ref)
            self = ready ? .main : .onboarding(me.onboarding?.step)
        } else {
            self = i.loadFailed ? .unreachable : .launching
        }
    }
}
