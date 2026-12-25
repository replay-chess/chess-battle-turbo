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
    /// What was chosen in the menu. It runs when the menu has left: two sheets cannot be open at the same time.
    @State private var chosen: (@MainActor () -> Void)?
    /// Who looked when the page was loaded.
    @State private var viewer: String?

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
            let isFresh = await model?.load(reload: true)
            let hasRows = await games?.reload()
            if isFresh == false || hasRows == false { toasts?.show("Couldn't refresh. Check your connection and try again.", kind: .error) }
        }
        .topBarTitle(who == .me ? "Profile" : "Player")
        .topBarTrailing {
            if let model, model.profile != nil {
                RCIconButton(.more, label: "More", kind: .ghost) { showsMenu = true }
            }
        }
        .task(id: services.session.me?.user.ref) { await start() }
        .task(id: model.map(ObjectIdentifier.init)) { await model?.follow { _ = await games?.reload() } }
        .onChange(of: isActive) { model?.watch(isActive) }
        .onAppear { model?.watch(isActive) }
        .onDisappear { model?.watch(false) }
        .rcSheet(isPresented: $showsMenu, title: model?.profile?.player.displayName ?? "Profile", onClosed: runChoice) { if let model { menu(model) } }
        .rcDialog(
            isPresented: $asksToBlock, title: "Block \(name)?",
            message: "They can't challenge you and you won't be paired with them. They aren't told.", confirm: "Block"
        ) { if let model { setBlocked(true, model) } }
        .shareProfile(isPresented: $isSharing, url: profileURL)
    }

    private var name: String { model?.profile?.player.displayName ?? "this player" }
    private var profileURL: URL { services.config.webURL("/@\(model?.profile?.player.username ?? "")") }

    private func start() async {
        // Somebody else looks, or somebody signed in on this page: nothing of the page before counts.
        let person = services.session.me?.user.ref
        if model == nil || viewer != person {
            model = ProfileModel(who: who, services: services)
            games = nil
            viewer = person
        }
        guard let model else { return }
        await model.load()
        guard !Task.isCancelled, let name = model.profile?.player.username, games?.username != name else { return }
        games = PlayerGames(username: name, isOwn: who == .me, services: services)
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
            RCMenuRow("Share Profile Link", icon: .share) { leave { isSharing = true } }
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

    private func leave(_ then: @escaping @MainActor () -> Void) {
        chosen = then
        showsMenu = false
    }

    private func runChoice() {
        let run = chosen
        chosen = nil
        run?()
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
    @Environment(\.rcHaptic) private var haptic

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
        return Button {
            guard !isOn else { return }
            selection = tab
            haptic(.valueStep)
        } label: {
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
