import RCData
import RCDesign
import SwiftUI

/// `.settings(.connected)` (`11` §6): Chess.com and Lichess, their imports, linking and unlinking.
struct ConnectedAccounts: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.toasts) private var toasts
    @Environment(\.screenActive) private var isActive
    @State private var model: ConnectedModel?
    /// The account that is about to be unlinked.
    @State private var leaving: ChessProvider?

    var body: some View {
        SettingsPage(spacing: RCSpacing.s12) {
            Text(verbatim: "Linked games feed your reviews, Mistake Bank and weakness profile. Importing never posts anything.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            if let model {
                switch model.state {
                case .loading: RCSkeletonGroup { VStack(spacing: RCSpacing.s12) { RCSkeleton(height: 190); RCSkeleton(height: 190) } }
                case .failed:
                    RCErrorState("Couldn't Load Your Accounts", message: "Check your connection and try again.", style: .card) { await model.load() }
                case .loaded: cards(model)
                }
            }
        }
        .settingsTitle(SettingsSection.connected.pageTitle)
        .refreshable { await model?.load() }
        .task {
            let model = self.model ?? ConnectedModel(services: services)
            model.say = { text, isGood in toasts?.show(text, kind: isGood ? .success : .error) }
            self.model = model
            await model.load()
        }
        .task(id: isActive && model?.isImporting == true) { if isActive { await model?.follow() } }
        .rcSheet(item: $leaving, title: "Disconnect") { provider in
            DisconnectSheet(provider: provider, importedCount: model?.account(provider)?.importedCount ?? 0) { deleteGames in
                if await model?.unlink(provider, deleteGames: deleteGames) == true { leaving = nil }
            } cancel: {
                leaving = nil
            }
        }
    }

    @ViewBuilder private func cards(_ model: ConnectedModel) -> some View {
        ForEach([ChessProvider.chesscom, .lichess], id: \.self) { provider in
            if let account = model.account(provider) {
                TimelineView(.periodic(from: .now, by: account.status == .rateLimited ? 1 : 30)) { _ in
                    LinkedCard(
                        account: account,
                        card: ConnectedCard(
                            account, now: model.now, isStarting: model.starting.contains(provider), isNew: model.linkedNow.contains(provider)),
                        now: model.now, model: model, help: { navigator.push(.helpPart("what-we-import")) }, disconnect: { leaving = provider })
                }
            } else {
                ProviderCard(provider: provider, title: "Not linked", tag: ("Off", .neutral)) {
                    if provider == .chesscom { ChessComForm(model: model) } else { LichessForm(model: model) }
                }
            }
        }
    }
}

/// The frame of a card: which site, whose account, how it is doing.
private struct ProviderCard<Content: View>: View {
    let provider: ChessProvider
    let title: String
    let tag: (title: String, tone: RCTone)
    @ViewBuilder let content: Content

    @ViewBuilder private var head: some View {
        RCTag(provider.title, size: .medium)
        Text(verbatim: title).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text).lineLimit(1)
    }

    private var state: some View { RCTag(tag.title, tone: tag.tone) }

    var body: some View {
        RCCard(padding: .regular) {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: RCSpacing.sheetGap) {
                        head
                        Spacer(minLength: 0)
                        state
                    }
                    VStack(alignment: .leading, spacing: RCSpacing.s8) {
                        head
                        state
                    }
                }
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("connected-\(provider.rawValue)")
    }
}

private struct LinkedCard: View {
    let account: LinkedAccount
    let card: ConnectedCard
    let now: Date
    let model: ConnectedModel
    let help: @MainActor () -> Void
    let disconnect: @MainActor () -> Void

    var body: some View {
        let provider = account.provider
        ProviderCard(provider: provider, title: card.username, tag: card.tag) {
            HStack(spacing: RCSpacing.s12) {
                RCAvatarView(card.username, seed: card.username, size: RCSize.avatarM).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    if let ratings = card.ratings { Text(verbatim: ratings).rcTextStyle(RCType.rating).foregroundStyle(RCColor.text) }
                    Text(verbatim: card.line).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let progress = card.progress {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    RCProgressBar(progress.share ?? 0, label: progress.label)
                    Text(verbatim: progress.label).rcTextStyle(RCType.tagMedium).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                }
            }
            notice
            SettingsSwitch(
                "Import new games every day", note: "About 3 a.m. your time",
                isOn: Binding { account.autoImport } set: { isOn in Task { await model.setAutoImport(provider, isOn) } })
            RCFlow(spacing: RCSpacing.s12, rowSpacing: RCSpacing.s8) {
                if card.offersSync {
                    RCButton("Sync Now", icon: .retry, kind: .secondary, isLoading: card.phase == .syncing, loadingTitle: "Syncing…") {
                        Task { await model.sync(provider) }
                    }
                    .disabled(!card.canSync && card.phase != .syncing)
                }
                Button(action: disconnect) {
                    Text(verbatim: "Disconnect").rcTextStyle(RCType.buttonSecondary).underline().foregroundStyle(RCColor.bad)
                        .frame(minHeight: RCSize.touchTarget).padding(.horizontal, RCSpacing.s4).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Disconnect \(provider.title)")
            }
        }
    }

    @ViewBuilder private var notice: some View {
        let provider = account.provider
        switch card.phase {
        case .limited:
            let left = account.nextAllowedSyncAt?.timeIntervalSince(now) ?? 0
            RCBanner("\(provider.title) is limiting requests. You can sync again in \(ConnectedCard.clock(left)).", kind: .warn)
        case .failed:
            RCBanner(card.notice ?? "", kind: .bad, action: ("Try Again", { Task { await model.sync(provider) } }))
        case .skipped: RCBanner(card.notice ?? "", kind: .info, action: ("Why?", help))
        case .closed, .gone: RCBanner(card.notice ?? "", kind: .bad)
        case .waiting: RCBanner(card.notice ?? "", kind: .info)
        case .linked, .syncing: EmptyView()
        }
    }
}

private struct ChessComForm: View {
    @Bindable var model: ConnectedModel
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "Enter your Chess.com username. We read your public games; you never share a password.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            if let found = model.found {
                FoundAccount(found: found, model: model)
            } else {
                RCField(nil, error: model.formError) {
                    let layout = textSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
                    layout {
                        RCTextField("Username", text: $model.typed)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.asciiCapable)
                            #endif
                            .submitLabel(.search)
                            .onSubmit { Task { await model.lookUp() } }
                            .accessibilityLabel("Chess.com username")
                            .accessibilityIdentifier("chesscom-username")
                        RCButton("Look Up", isLoading: model.isLookingUp, loadingTitle: "Looking…") { Task { await model.lookUp() } }
                            .disabled(model.typed.trimmingCharacters(in: .whitespaces).isEmpty || isWaiting)
                    }
                }
                if let retryAt = model.formRetryAt {
                    TimelineView(.periodic(from: .now, by: 1)) { _ in
                        let left = retryAt.timeIntervalSince(model.now)
                        if left > 0 {
                            Text(verbatim: "Too many searches. Try again in \(ConnectedCard.clock(left)).").rcTextStyle(RCType.ui)
                                .foregroundStyle(RCColor.warn)
                        }
                    }
                }
            }
        }
    }

    private var isWaiting: Bool { (model.formRetryAt ?? .distantPast) > model.now }
}

/// "Is this you?"
private struct FoundAccount: View {
    let found: AccountLookup
    let model: ConnectedModel

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(spacing: RCSpacing.s12) {
                RCAvatarView(found.profile.displayUsername, seed: found.profile.username, size: RCSize.avatarM).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: found.profile.displayUsername).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                    Text(verbatim: facts).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
            RCFlow(spacing: RCSpacing.s8, rowSpacing: RCSpacing.s8) {
                RCButton("Link This Account", isLoading: model.isLinking, loadingTitle: "Linking…") { Task { await model.link() } }
                RCButton("Not Me", kind: .secondary) { model.forgetFound() }.disabled(model.isLinking)
            }
        }
        .padding(RCSpacing.s12)
        .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
    }

    private var facts: String {
        let games = found.totalRatedGames
        let count = games == 0 ? "No rated games yet" : games == 1 ? "1 rated game" : "\(ConnectedCard.number(games)) rated games"
        return [ConnectedCard.ratings(found.ratings), count].compactMap { $0 }.joined(separator: " · ")
    }
}

private struct LichessForm: View {
    let model: ConnectedModel

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "Sign in on Lichess and approve read-only access to your games. You come straight back here.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            if let error = model.lichessError { RCBanner(error, kind: .warn) }
            RCButton("Connect Lichess", kind: .secondary, isLoading: model.isConnecting, loadingTitle: "Waiting for Lichess…") {
                Task { await model.connectLichess() }
            }
        }
    }
}

private struct DisconnectSheet: View {
    let provider: ChessProvider
    let importedCount: Int
    let confirm: @MainActor (Bool) async -> Void
    let cancel: @MainActor () -> Void
    @State private var deleteGames = false
    @State private var isBusy = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            Text(verbatim: "Disconnect \(provider.title)?").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: "New games stop importing. Games already imported stay in your archive unless you remove them.")
                .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if importedCount > 0 {
                RCCheckbox(
                    importedCount == 1
                        ? "Also delete the 1 imported game and its review"
                        : "Also delete the \(ConnectedCard.number(importedCount)) imported games and their reviews", isOn: $deleteGames)
            }
            VStack(spacing: RCSpacing.sheetGap) {
                RCButton("Disconnect", kind: .danger, fills: true, isLoading: isBusy, loadingTitle: "Disconnecting…") {
                    isBusy = true
                    Task {
                        await confirm(deleteGames)
                        isBusy = false
                    }
                }
                RCButton("Keep It", kind: .secondary, fills: true, action: cancel).disabled(isBusy)
            }
        }
    }
}
