import RCData
import RCDesign
import SwiftUI

// MARK: - Link (ON2)

struct LinkStep: View {
    @Bindable var model: OnboardingModel
    @FocusState private var isTyping: Bool
    @Environment(\.navigator) private var navigator

    var body: some View {
        OnboardingPage {
            StepTitle(
                "Bring your games.",
                "We read your public games so the coach can start from how you really play. We never ask for your password.",
                art: .onbLink)
            chessCom
            lichess
            importFacts
        } footer: {
            RCButton(
                "Continue", trailingIcon: .forward, size: .large, fills: true, isLoading: model.work == .saving || model.work == .lookingUp,
                loadingTitle: model.work == .lookingUp ? "Looking up…" : nil
            ) {
                isTyping = false
                Task { await model.continueFromLink() }
            }
            .disabled(model.isBusy && model.work != .saving && model.work != .lookingUp)
            .accessibilityIdentifier("onboarding-next")
            SkipButton(title: "Skip for Now", model: model) { await model.skipLinking() }
        }
        .task(id: model.lookup) { await model.countDown() }
        .onAppear { if model.asksForName { isTyping = true } }
        .onChange(of: model.lookup) { _, lookup in if let words = Self.words(lookup) { AccessibilityNotification.Announcement(words).post() } }
    }

    // MARK: Chess.com

    private var chessCom: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                SiteHead(name: "Chess.com", note: "Public games only")
                if let account = model.linked.first(where: { $0.provider == .chesscom }) {
                    LinkedNote(username: account.username)
                } else {
                    RCField("Chess.com Username") {
                        RCTextField("magnus_42", text: $model.username, isLarge: true, showsClear: true)
                            .focused($isTyping)
                            .autocorrectionDisabled()
                            .submitLabel(.search)
                            .onSubmit { Task { await model.lookUp() } }
                            .inputKind(.name)
                            .accessibilityIdentifier("link-username")
                    }
                    .disabled(model.work == .lookingUp)
                    answer
                    RCButton("Look Up Profile", kind: .secondary, fills: true, isLoading: model.work == .lookingUp, loadingTitle: "Looking up…") {
                        isTyping = false
                        Task { await model.lookUp() }
                    }
                    .disabled(isLimited || model.isBusy && model.work != .lookingUp)
                    .accessibilityIdentifier("link-lookup")
                }
            }
        }
    }

    private var isLimited: Bool { if case .limited = model.lookup { true } else { false } }

    @ViewBuilder private var answer: some View {
        switch model.lookup {
        case .none: EmptyView()
        case .found(let account):
            if account.status == .isPrivate {
                StepNote(Self.words(model.lookup) ?? "")
            } else {
                StepNote(Self.found(account), .good).accessibilityIdentifier("link-found")
            }
        case .limited(let until):
            StepNote(
                Text("Chess.com is limiting lookups right now. Try again in ")
                    + Text(verbatim: AuthFlowModel.clockText(model.secondsLeft(until: until))).font(RCType.move.font) + Text("."))
        case .linkedElsewhere:
            VStack(alignment: .leading, spacing: 0) {
                StepNote("This Chess.com account is linked to another ReplayChess account. Sign in with that account, or contact us.")
                RCButton("Contact Us", kind: .text) { navigator.present(.contact) }.padding(.leading, -RCSpacing.s4)
            }
        default: StepNote(Self.words(model.lookup) ?? "").accessibilityIdentifier("link-problem")
        }
    }

    private static func found(_ account: AccountLookup) -> Text {
        let name = Text("Found ") + Text(verbatim: account.profile.displayUsername).font(RCType.uiStrong.font)
        guard account.totalRatedGames > 0 else { return name + Text(" · no rated games yet") }
        let headline = account.headline.map { " · \($0.timeClass.title) \($0.rating)" } ?? ""
        return name + Text(verbatim: "\(headline) · \(account.totalRatedGames.formatted()) rated \(account.totalRatedGames == 1 ? "game" : "games")")
    }

    static func words(_ lookup: OnboardingModel.Lookup) -> String? {
        switch lookup {
        case .none, .limited, .linkedElsewhere: nil
        case .missing: "Type your username, or skip this for now."
        case .wrongFormat: "Chess.com usernames are 3–25 letters, digits, - or _."
        case .found(let account):
            account.status == .isPrivate
                ? "This profile is closed or its games are private, so we can’t import them. You can still continue and play here first."
                : "Found \(account.profile.displayUsername)."
        case .notFound(let name): "We couldn’t find “\(name)” on Chess.com. Check the spelling; usernames have no spaces."
        case .unreachable: "Chess.com didn’t answer. Try again in a moment."
        case .offline: "Couldn’t reach the server. Check your connection and try again."
        case .other(let message): message
        }
    }

    // MARK: Lichess

    private var lichess: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                SiteHead(name: "Lichess", note: nil)
                if let account = model.linked.first(where: { $0.provider == .lichess }) {
                    LinkedNote(username: account.username)
                } else {
                    Text("Opens Lichess to approve read-only access.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    if let problem = model.lichessProblem { StepNote(problem).accessibilityIdentifier("lichess-problem") }
                    RCButton(
                        "Connect Lichess", trailingIcon: .externalLink, kind: .secondary, fills: true, isLoading: model.work == .lichess,
                        loadingTitle: "Waiting for Lichess…"
                    ) {
                        isTyping = false
                        Task { await model.connectLichess() }
                    }
                    .disabled(model.isBusy && model.work != .lichess)
                    .accessibilityIdentifier("link-lichess")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    // MARK: What is imported

    private var importFacts: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.sheetGap) {
                StepLabel("What we import")
                fact("Your last 12 months of rated games, in the background")
                fact("Ratings per time control, to pitch the coach at your level")
                fact("New games every day, until you disconnect")
                fact("Never your password, messages or friends", isNever: true)
                Text("Disconnect any time in Settings · Connected accounts.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func fact(_ text: String, isNever: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
            (isNever ? RCIcon.close : .selected).scaled(size: RCSize.iconControl)
                .foregroundStyle(isNever ? RCColor.textSoft : RCColor.text)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
            Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(isNever ? RCColor.textSoft : RCColor.text)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct SiteHead: View {
    let name: String
    let note: String?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                title
                Spacer(minLength: RCSpacing.s12)
                detail
            }
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                title
                detail
            }
        }
    }

    private var title: some View {
        Text(verbatim: name).rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var detail: some View {
        if let note { Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft) }
    }
}

private struct LinkedNote: View {
    let username: String

    var body: some View {
        StepNote(Text("Linked as ") + Text(verbatim: username).font(RCType.uiStrong.font), .good)
    }
}

// MARK: - Is this you? (ON3)

struct ConfirmStep: View {
    let model: OnboardingModel
    @Environment(\.navigator) private var navigator

    var body: some View {
        OnboardingPage {
            StepTitle("Is this you?", lead)
            if let candidate = model.candidate { page(candidate) }
        } footer: {
            RCButton(
                "That’s Me", trailingIcon: .forward, size: .large, fills: true, isLoading: model.work == .linking || model.work == .saving,
                loadingTitle: model.work == .linking ? "Linking…" : nil
            ) { Task { await model.thatsMe() } }
                .disabled(model.candidate?.account == nil || model.work == .unlinking)
                .accessibilityIdentifier("onboarding-next")
            RCButton("Not Me", kind: .secondary, size: .large, fills: true, isLoading: model.work == .unlinking) { Task { await model.notMe() } }
                .disabled(model.isBusy && model.work != .unlinking)
                .accessibilityIdentifier("confirm-notme")
        }
        .task(id: model.candidate?.limitedUntil) { await model.countDown() }
    }

    /// When the import starts depends on the plan that comes later; nobody is told that a trial begins when there is none.
    private var lead: String {
        model.isMember
            ? "Check the profile before we import. The import runs in the background."
            : "Check the profile before we import. The import starts with your membership and runs in the background."
    }

    @ViewBuilder private func page(_ candidate: OnboardingModel.Candidate) -> some View {
        if let problem = candidate.problem {
            let left = model.secondsLeft(until: candidate.limitedUntil)
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                RCBanner(left > 0 ? "\(problem) Try again in \(AuthFlowModel.clockText(left))." : problem, kind: .bad)
                    .accessibilityIdentifier("confirm-problem")
                if problem == OnboardingModel.elsewhere {
                    RCButton("Contact Us", kind: .text) { navigator.present(.contact) }.padding(.leading, -RCSpacing.s4)
                }
                if candidate.account == nil {
                    RCButton("Try Again", icon: .retry, kind: .secondary) { Task { await model.loadCandidate() } }.disabled(left > 0)
                }
            }
        }
        if let account = candidate.account {
            ProfileCard(provider: candidate.provider, account: account, timeZone: model.timeZone)
            RecentGames(candidate: candidate, now: model.now, timeZone: model.timeZone)
        } else if candidate.problem == nil {
            RCSkeletonGroup {
                VStack(spacing: RCSpacing.s16) {
                    RCSkeleton(height: 188)
                    RCSkeleton(height: 190)
                }
            }
            .accessibilityLabel("Loading the profile")
        }
    }
}

private struct ProfileCard: View {
    let provider: ChessProvider
    let account: AccountLookup
    let timeZone: TimeZone
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                HStack(spacing: RCSpacing.s12) {
                    Text(verbatim: rcInitials(account.profile.displayUsername)).font(RCType.move.fixedFont()).foregroundStyle(RCColor.text)
                        .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
                        .background { Circle().fill(RCColor.fill) }
                        .overlay { Circle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                            if let title = account.profile.title { RCTag(title, tone: .ink) }
                            Text(verbatim: account.profile.displayUsername).rcTextStyle(RCType.navTitle, capped: false).foregroundStyle(RCColor.text)
                        }
                        Text(verbatim: facts).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    }
                }
                .accessibilityElement(children: .combine)
                RCStatGrid(
                    pools.map { .init($0.title, value: account.ratings[$0].map { "\($0.rating)" } ?? "—") },
                    columns: textSize.isAccessibilitySize ? 2 : 4)
                if account.totalRatedGames > 0 {
                    HStack {
                        Text("Rated games").rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                        Spacer()
                        Text(verbatim: account.totalRatedGames.formatted()).rcTextStyle(RCType.move).foregroundStyle(RCColor.text)
                    }
                    .accessibilityElement(children: .combine)
                } else {
                    Text("No rated games yet. The coach will start from your first game here.")
                        .rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
            }
        }
        .accessibilityIdentifier("confirm-profile")
    }

    private var pools: [TimeClass] { [.rapid, .blitz, .bullet, provider == .lichess ? .classical : .daily] }

    /// "Chess.com · joined March 2021 · Portugal"
    private var facts: String {
        var parts = [provider.siteName]
        if let joined = account.profile.joinedAt {
            var style = Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: timeZone)
            style = style.month(.wide).year()
            parts.append("joined \(joined.formatted(style))")
        }
        if let code = account.profile.countryCode, let country = Locale(identifier: "en_GB").localizedString(forRegionCode: code) { parts.append(country) }
        return parts.joined(separator: " · ")
    }
}

private struct RecentGames: View {
    let candidate: OnboardingModel.Candidate
    let now: Date
    let timeZone: TimeZone
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        RCCard("Most recent games", padding: .none) {
            switch candidate.recent {
            case .loading:
                RCSkeletonGroup {
                    VStack(spacing: RCSpacing.s12) { ForEach(0..<3, id: \.self) { _ in RCSkeleton(height: 28) } }.padding(RCSpacing.s12)
                }
                .accessibilityLabel("Loading the last games")
            case .unavailable: line("Couldn’t load recent games.")
            case .games(let games) where games.isEmpty:
                line(candidate.account?.status == .isPrivate ? "Nothing to import yet." : "No recent rated games.")
            case .games(let games):
                VStack(spacing: 0) {
                    ForEach(Array(games.prefix(width == .regular ? 5 : 3).enumerated()), id: \.offset) { i, game in
                        if i > 0 { RCRule(RCColor.borderSubtle) }
                        row(game)
                    }
                }
            }
        }
    }

    private func line(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            .frame(maxWidth: .infinity, alignment: .leading).padding(RCSpacing.s12)
    }

    private func row(_ game: AccountPreview.Game) -> some View {
        HStack(spacing: RCSpacing.s12) {
            ZStack(alignment: .leading) {
                // Every row starts at the same place, whatever the longest word is.
                RCTag("Loss").hidden()
                RCTag("Draw").hidden()
                switch game.result {
                case .win: RCTag("Win", tone: .good)
                case .loss: RCTag("Loss", tone: .bad)
                case .draw, .unknown: RCTag("Draw")
                }
            }
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                (Text(verbatim: game.opponentName)
                    + Text(verbatim: game.opponentRating.map { " (\($0))" } ?? "").font(RCType.rating.font).foregroundStyle(RCColor.textSoft))
                    .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text).lineLimit(1)
                if let opening = game.openingName {
                    Text(verbatim: opening).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: Self.day(game.endedAt, now: now, timeZone: timeZone)).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
        }
        .padding(.horizontal, RCSpacing.s12)
        .padding(.vertical, RCSpacing.sheetGap)
        .accessibilityElement(children: .combine)
    }

    /// "Today", "Yesterday", "12 Nov", "12 Nov 2025"
    static func day(_ date: Date, now: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        if days == 0 { return "Today" }
        if days == 1 { return "Yesterday" }
        var style = Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: timeZone)
        style = style.day().month(.abbreviated)
        if calendar.component(.year, from: date) != calendar.component(.year, from: now) { style = style.year() }
        return date.formatted(style)
    }
}
