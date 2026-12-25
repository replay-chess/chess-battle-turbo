import RCData
import RCDesign
import RCRealtime
import SwiftUI

struct ProfileHeader: View {
    let model: ProfileModel
    let profile: PlayerProfile
    let showMenu: @MainActor () -> Void
    let unblock: @MainActor () -> Void

    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    private var player: PlayerProfile.Player { profile.player }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if let online = model.online { presence(online) }
            identity
            if let bio = player.bio, !bio.isEmpty, !model.isLimited {
                Text(verbatim: bio).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
            }
            if model.isOwn, profile.states.notLinked {
                RCButton("Link Chess.com or Lichess", icon: .settingsConnections, kind: .secondary, size: .small) { navigator.push(.settings(.connected)) }
            } else if !model.isLimited, !player.linked.isEmpty {
                if textSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: RCSpacing.s4) { linked }
                } else {
                    RCFlow(spacing: RCSpacing.s16, rowSpacing: RCSpacing.s4) { linked }
                }
            }
            actions
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.top, RCSpacing.s8)
        .padding(.bottom, RCSpacing.s12)
    }

    private var linked: some View {
        ForEach(player.linked, id: \.provider) { linked in
            Text(verbatim: "\(linked.provider.displayName) \(linked.username)").rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
        }
    }

    private var identity: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s12)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        return layout {
            RCAvatarView(player.displayName, seed: player.ref, url: player.avatarUrl.flatMap(URL.init(string:)), size: RCSize.avatarL)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                Text(verbatim: player.displayName).rcTextStyle(RCType.result).foregroundStyle(RCColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: ProfileText.meta(player, isOwn: model.isOwn)).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                if !model.isOwn {
                    Text(verbatim: "@\(player.username) · \(ProfileText.joined(player.joinedAt))").rcTextStyle(RCType.axis)
                        .foregroundStyle(RCColor.textSoft)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if model.isOwn { RCButton("Edit", kind: .secondary, size: .small) { navigator.push(.profileEdit) }.accessibilityLabel("Edit profile") }
        }
    }

    private func presence(_ presence: Presence) -> some View {
        HStack(spacing: RCSpacing.s8) {
            Rectangle().fill(RCColor.good).frame(width: 8, height: 8)
            Text(verbatim: ["Online now", presence.activity.map { "playing \($0.label)" }].compactMap { $0 }.joined(separator: " · "))
                .rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var actions: some View {
        if model.isOwn {
            EmptyView()
        } else if !model.isSignedIn {
            GuestCard(name: player.displayName)
        } else if model.isBlocked {
            RCCard(padding: .compact) {
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: "You blocked \(player.displayName). They can't challenge you or be paired with you.")
                        .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    RCButton("Unblock", kind: .secondary, size: .small, isLoading: model.isBlocking, loadingTitle: "Unblocking…", action: unblock)
                }
            }
        } else if model.isSelf {
            Text(verbatim: "This is how others see your profile.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
        } else {
            let watched = model.online?.activity.flatMap { $0.spectatable ? $0.gameRef : nil }
            if model.canChallenge || watched != nil {
                let layout = textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
                layout {
                    if model.canChallenge {
                        RCButton("Challenge", icon: .tabPlay, fills: true) {
                            navigator.push(.play(PlayHubLink(tab: .friend, opponent: player.username.lowercased())))
                        }
                    }
                    if let watched { RCButton("Watch Live", icon: .spectate, kind: .secondary, fills: true) { navigator.push(.game(ref: watched)) } }
                }
            } else if model.relation?.relation == .nonMember {
                RCButton("Start 7-Day Free Trial", fills: true) { navigator.showPaywall(.trialAvailable) }
            }
        }
    }
}

/// Without an account the page can be read; playing needs one.
struct GuestCard: View {
    let name: String
    @Environment(\.navigator) private var navigator

    var body: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                Text(verbatim: "Play \(name) From a Legend Position").rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                Text(verbatim: "ReplayChess coaches you from your own games. Create an account to challenge \(name) and keep your history.")
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                RCButton("Start Coaching", fills: true) { navigator.present(.signUp) }
                RCButton("I Have an Account", kind: .secondary, fills: true) { navigator.present(.signIn) }
            }
        }
    }
}

struct PrivateProfile: View {
    let name: String

    var body: some View {
        RCEmptyState(
            "This Profile Is Private", message: "\(name) shares only their name and rating. Games, stats and milestones are hidden.",
            icon: .privateTournament, style: .card)
    }
}

/// The account exists and has no name in links yet.
struct NoUsername: View {
    @Environment(\.navigator) private var navigator

    var body: some View {
        RCEmptyState(
            "Pick Your Profile Link First", message: "Choose a username, then your profile opens here and friends can find you.", icon: .tabProfile,
            primary: .init("Choose a Username") { navigator.push(.settings(.account)) })
            .padding(.top, RCSpacing.s48)
    }
}
