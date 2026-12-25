import RCData
import RCDesign
import SwiftUI

/// `.settings`: the list, one page of it, or on a wide tablet both side by side.
struct SettingsScreen: View {
    let section: SettingsSection?

    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var width: CGFloat = 0
    /// The page beside the list.
    @State private var open: SettingsSection?

    var body: some View {
        Group {
            if width == 0 {
                Color.clear
            } else if isSplit {
                HStack(spacing: 0) {
                    SettingsList(selected: shown) { open = $0 }.frame(width: SettingsLayout.listWidth)
                    RCRule(axis: .vertical).ignoresSafeArea(edges: .vertical)
                    SettingsSectionPage(section: shown).id(shown).environment(\.settingsIsSplit, true).frame(maxWidth: .infinity)
                }
                .topBarTitle("Settings")
            } else if let section {
                SettingsSectionPage(section: section)
            } else {
                SettingsList(selected: nil, select: nil)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    /// Large letters need the whole width.
    private var isSplit: Bool { sizeClass == .regular && width >= SettingsLayout.splitWidth && !textSize.isAccessibilitySize }
    private var shown: SettingsSection { open ?? section ?? .board }
}

struct SettingsSectionPage: View {
    let section: SettingsSection
    @Environment(\.services) private var services

    var body: some View {
        if section.needsMembership && !services.session.isMember {
            MembersOnlyPage(section: section)
        } else {
            switch section {
            case .board: BoardSettings()
            case .pieces: PieceSettings()
            case .sounds: SoundSettings()
            case .training: TrainingSettings()
            case .appearance: AppearanceSettings()
            case .notifications: NotificationSettings()
            case .account: AccountSettings()
            case .connected: ConnectedAccounts()
            }
        }
    }
}

extension SettingsSection {
    /// Training plans and the weakness profile exist for members only. The board, sounds and the look of the app are also
    /// used by who plays the computer without a membership (ARCHITECTURE R22).
    var needsMembership: Bool { self == .training }

    var icon: RCIcon {
        switch self {
        case .board: .settingsBoard
        case .pieces: .settingsPieces
        case .sounds: .settingsSounds
        case .training: .settingsTraining
        case .appearance: .settingsAppearance
        case .notifications: .settingsNotifications
        case .account: .settingsAccount
        case .connected: .settingsConnections
        }
    }

    /// The page's name in the bar and in the list.
    var pageTitle: String { self == .sounds ? "Sounds and Voice" : title }
}

/// Reached by a link: the list does not offer these pages to who is not a member.
private struct MembersOnlyPage: View {
    let section: SettingsSection
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        RCEmptyState(
            "Part of Coaching", message: "Your training plan and weakness profile come with a coaching membership.", icon: section.icon,
            primary: .init("See Membership") {
                navigator.showPaywall(services.session.me?.entitlement.paywallReason ?? .trialAvailable)
            })
        .settingsTitle(section.pageTitle)
    }
}

// MARK: - The list

private struct SettingsList: View {
    /// The page that is open beside the list.
    let selected: SettingsSection?
    /// Nil: a row pushes its page.
    let select: ((SettingsSection) -> Void)?

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var training: TrainPrefs?
    @State private var isSigningOut = false
    @State private var asksToSignOut = false

    var body: some View {
        let session = services.session
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                if selected == nil {
                    Text(verbatim: "Settings").rcTextStyle(RCType.title(screenHeight: RCScreen.height)).foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                }
                memberCard
                group("Play") {
                    row(.board, SettingsSummary.board(prefs.board))
                    row(.pieces, SettingsSummary.pieces(prefs.pieces))
                    row(.sounds, SettingsSummary.sounds(prefs.sound))
                    if hasTraining { row(.training, training.map(SettingsSummary.training) ?? "Daily plan and reminders") }
                }
                group("App") {
                    row(.appearance, SettingsSummary.appearance(prefs.appearance))
                    row(.notifications, SettingsSummary.notifications(prefs.notifications))
                }
                group("Account") {
                    row(.account, session.me.map { SettingsSummary.masked(email: $0.user.email) } ?? "Email, password, your data")
                    row(.connected, SettingsSummary.connected(session.me?.accounts))
                    SettingsLink("Membership", icon: .settingsMembership, note: SettingsSummary.membership(session.me?.entitlement)) {
                        navigator.push(.membership)
                    }
                }
                group("Support") {
                    SettingsLink("Help", icon: .help) { navigator.push(.help) }
                    SettingsLink("Contact", icon: .mail) { navigator.push(.contact) }
                    SettingsLink("Blocked Players", icon: .security) { navigator.push(.blockedPlayers) }
                    SettingsLink("How We Grade", icon: .engineLineOnly) { navigator.push(.howWeGrade) }
                }
                group("Legal") {
                    ForEach(LegalPage.allCases, id: \.self) { page in
                        SettingsLink(page.title, icon: nil) { navigator.push(.legal(page)) }
                    }
                }
                foot
            }
            .frame(maxWidth: SettingsLayout.pageWidth, alignment: .leading)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s12)
            .frame(maxWidth: .infinity)
        }
        .task(id: hasTraining) {
            guard hasTraining else { return }
            training = await services.api.cached(.trainPrefs())?.value ?? training
            training = (try? await services.api.value(.trainPrefs())) ?? training
        }
        .rcDialog(
            isPresented: $asksToSignOut, title: "Sign Out?",
            message: "Your games and progress stay in your account. This device forgets them until you sign in again.",
            confirm: "Sign Out", isDanger: false
        ) {
            isSigningOut = true
            Task {
                await services.session.signOut()
                isSigningOut = false
            }
        }
    }

    private var prefs: Preferences { services.prefs.value }
    private var hasTraining: Bool { services.session.isMember && services.session.flag("train") }

    @ViewBuilder private var memberCard: some View {
        if let me = services.session.me {
            Button { navigator.push(.profile()) } label: {
                // A name does not break in the middle of a word for a picture.
                let layout = textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
                layout {
                    RCAvatarView(me.user.name, seed: me.user.ref, url: me.user.avatarUrl.flatMap(URL.init(string:)), size: RCSize.touchTarget)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Text(verbatim: me.user.name).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                        Text(verbatim: SettingsSummary.membership(me.entitlement)).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !textSize.isAccessibilitySize { RCIcon.rowChevron.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft) }
                }
                .padding(.horizontal, RCSpacing.s12)
                .padding(.vertical, RCSpacing.sheetGap)
                .frame(minHeight: RCSize.rowHub)
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
            }
            .buttonStyle(.rcCard)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens your profile")
        }
    }

    private func group(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                .padding(.horizontal, RCSpacing.s12).padding(.top, RCSpacing.s12).padding(.bottom, RCSpacing.s4)
                .accessibilityAddTraits(.isHeader)
            rows()
        }
        .padding(.bottom, RCSpacing.s4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .contain)
    }

    private func row(_ section: SettingsSection, _ note: String) -> some View {
        SettingsLink(section.pageTitle, icon: section.icon, note: note, isOn: section == selected) {
            if let select { select(section) } else { navigator.push(.settings(section)) }
        }
        .accessibilityIdentifier("settings-\(section.rawValue)")
    }

    private var foot: some View {
        VStack(spacing: RCSpacing.s8) {
            RCButton("Sign Out", icon: .signOut, kind: .secondary, fills: true, isLoading: isSigningOut, loadingTitle: "Signing Out…") {
                asksToSignOut = true
            }
            Text(verbatim: "ReplayChess \(services.config.version) (\(services.config.build))").rcTextStyle(RCType.axis)
                .foregroundStyle(RCColor.textSoft).padding(.top, RCSpacing.s8)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, RCSpacing.s4)
    }
}

/// A row of the list: icon, name, what is set now, an arrow.
struct SettingsLink: View {
    private let title: String
    private let icon: RCIcon?
    private let note: String?
    private let isOn: Bool
    private let action: @MainActor () -> Void

    init(_ title: String, icon: RCIcon?, note: String? = nil, isOn: Bool = false, action: @escaping @MainActor () -> Void) {
        self.title = title
        self.icon = icon
        self.note = note
        self.isOn = isOn
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s12) {
                if let icon { icon.scaled(size: RCSize.iconControlBar, weight: .row).foregroundStyle(RCColor.text).frame(width: RCSize.iconTab) }
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                RCIcon.rowChevron.scaled(size: 14).foregroundStyle(RCColor.textSoft)
            }
            .padding(.horizontal, RCSpacing.s12)
            .padding(.vertical, RCSpacing.s6)
            .frame(minHeight: note == nil ? RCSize.touchTarget : RCSize.rowSettings)
            .background(isOn ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
        }
        .buttonStyle(.rcCard)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
    }
}
