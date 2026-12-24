import RCData
import RCDesign
import RCRealtime
import SwiftUI

/// `.profile`, `.player`, `.playerRef` (`11` §10; PA4:Profile, F4:Profile…, F4:ProfileOther).
struct ProfileScreen: View {
    static let pageWidth: CGFloat = 720

    let who: ProfileModel.Who
    @State var tab: ProfileTab

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @State private var model: ProfileModel?
    @State private var games: PlayerGames?
    @State private var showsMenu = false
    @State private var asksToBlock = false
    @State private var isSharing = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                if let model { page(model) } else { ProfileSkeleton() }
            }
            .frame(maxWidth: Self.pageWidth)
            .frame(maxWidth: .infinity)
            .padding(.bottom, RCSpacing.s32)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable {
            await model?.load(reload: true)
            await games?.reload()
        }
        .topBarTitle(who == .me ? "Profile" : "Player")
        .topBarTrailing {
            if let model, model.profile != nil {
                RCIconButton(.more, label: "More", kind: .ghost) { showsMenu = true }
            }
        }
        .task(id: services.session.me?.user.ref) { await start() }
        .onChange(of: isActive) { model?.watch(isActive) }
        .rcSheet(isPresented: $showsMenu, title: model?.profile?.player.displayName ?? "Profile") { if let model { menu(model) } }
        .rcDialog(
            isPresented: $asksToBlock, title: "Block \(name)?",
            message: "They can't challenge you and you won't be paired with them. They aren't told.", confirm: "Block"
        ) { if let model { setBlocked(true, model) } }
        .shareProfile(isPresented: $isSharing, url: profileURL)
    }

    private var name: String { model?.profile?.player.displayName ?? "this player" }
    private var profileURL: URL { services.config.webURL("/@\(model?.profile?.player.username ?? "")") }

    private func start() async {
        let model = ProfileModel(who: who, services: services)
        // Signing in changes what the page may show.
        if self.model?.profile == nil || self.model?.isSignedIn != (services.session.me != nil) || self.model == nil { self.model = model }
        await self.model?.load()
        if games == nil, let name = self.model?.profile?.player.username { games = PlayerGames(username: name, isOwn: who == .me, services: services) }
    }

    // MARK: - States

    @ViewBuilder private func page(_ model: ProfileModel) -> some View {
        switch model.state {
        case .loading: ProfileSkeleton()
        case .failed:
            RCErrorState("Couldn't Load This Profile", message: "Check your connection and try again.") { await model.load() }
                .padding(.top, RCSpacing.s48)
        case .missing where model.isOwn: NoUsername()
        case .missing: PlayerNotFound(who: who)
        case .loaded(let profile):
            ProfileHeader(model: model, profile: profile) { showsMenu = true } unblock: { setBlocked(false, model) }
            if model.isLimited {
                PrivateProfile(name: profile.player.displayName).padding(.horizontal, RCSpacing.screenMargin)
            } else {
                Section { panel(model, profile).padding(.horizontal, RCSpacing.screenMargin).padding(.top, RCSpacing.s12) } header: {
                    ProfileTabs(selection: $tab)
                }
            }
        }
    }

    @ViewBuilder private func panel(_ model: ProfileModel, _ profile: PlayerProfile) -> some View {
        switch tab {
        case .overview: OverviewPanel(model: model, profile: profile) { tab = $0 }
        case .games: if let games { GamesPanel(games: games, model: model) } else { ProfileRowsSkeleton() }
        case .stats: StatsPanel(model: model, profile: profile)
        case .milestones: MilestonesPanel(model: model)
        }
    }

    // MARK: - Menu

    @ViewBuilder private func menu(_ model: ProfileModel) -> some View {
        VStack(spacing: 0) {
            RCMenuRow("Share Profile Link", icon: .share) {
                showsMenu = false
                isSharing = true
            }
            if model.isOwn {
                RCMenuRow("See It as Others Do", icon: .showSolution) {
                    leave { navigator.push(.player(username: model.profile?.player.username ?? "")) }
                }
                RCMenuRow("Settings", icon: .settings) { leave { navigator.push(.settings()) } }
                RCMenuRow("Membership", icon: .settingsMembership) { leave { navigator.push(.membership) } }
            } else if !model.isSelf, let player = model.profile?.player {
                RCMenuRow("Report \(player.displayName)", icon: .report) {
                    leave { navigator.present(.report(.player(ref: player.ref, name: player.displayName, username: player.username))) }
                }
                if model.isSignedIn {
                    if model.isBlocked {
                        RCMenuRow("Unblock \(player.displayName)", icon: .security) { leave { setBlocked(false, model) } }
                    } else {
                        RCMenuRow("Block \(player.displayName)", icon: .security, isDanger: true) { leave { asksToBlock = true } }
                    }
                }
            }
        }
    }

    /// The menu closes first: two sheets cannot be open at the same time.
    private func leave(_ then: @escaping @MainActor () -> Void) {
        showsMenu = false
        Task {
            try? await Task.sleep(for: .milliseconds(350))
            then()
        }
    }

    private func setBlocked(_ blocked: Bool, _ model: ProfileModel) {
        let name = name
        Task {
            guard await model.setBlocked(blocked) else {
                toasts?.show("Couldn't update the block. Try again.", kind: .error)
                return
            }
            if blocked {
                toasts?.show(.undo("\(name) blocked. They can't challenge you or be paired with you.") { setBlocked(false, model) })
            } else {
                toasts?.show("\(name) unblocked.", kind: .success)
            }
        }
    }
}

/// Four equal tabs with a line under the open one. They stay at the top while the page scrolls.
struct ProfileTabs: View {
    @Binding var selection: ProfileTab
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Group {
            if textSize.isAccessibilitySize {
                RCTabs(ProfileTab.allCases, selection: $selection) { $0.title }
            } else {
                HStack(spacing: 0) { ForEach(ProfileTab.allCases, id: \.self, content: tab) }
                    .overlay(alignment: .bottom) { RCRule(RCColor.border) }
            }
        }
        .background(RCColor.bg, ignoresSafeAreaEdges: [])
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
    }

    private func tab(_ tab: ProfileTab) -> some View {
        let isOn = tab == selection
        return Button { selection = tab } label: {
            Text(verbatim: tab.title).rcTextStyle(isOn ? RCType.uiStrong : RCType.ui).lineLimit(1).minimumScaleFactor(0.8)
                .foregroundStyle(isOn ? RCColor.text : RCColor.textSoft)
                .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget)
                .overlay(alignment: .bottom) { if isOn { Rectangle().fill(RCColor.accent).frame(height: 2) } }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityIdentifier("profile-tab-\(tab.rawValue)")
    }
}

extension ProfileTab {
    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

/// The identity row, the tabs and the rating card, in grey.
struct ProfileSkeleton: View {
    var body: some View {
        RCSkeletonGroup {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                HStack(spacing: RCSpacing.s12) {
                    RCSkeleton(width: RCSize.avatarL, height: RCSize.avatarL, isCircle: true)
                    VStack(alignment: .leading, spacing: RCSpacing.s8) {
                        RCSkeleton(width: 160, height: 24)
                        RCSkeleton(width: 220, height: 12)
                    }
                }
                RCSkeleton(height: RCSize.touchTarget)
                RCSkeleton(height: 210)
                RCSkeleton(height: 48)
                ProfileRowsSkeleton()
            }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.s8)
        }
        .accessibilityLabel("Loading profile")
    }
}

struct ProfileRowsSkeleton: View {
    var body: some View { RCSkeletonGroup { VStack(spacing: RCSpacing.s8) { ForEach(0..<5, id: \.self) { _ in RCSkeletonRow() } } } }
}
