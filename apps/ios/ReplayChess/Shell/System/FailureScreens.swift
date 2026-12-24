import RCData
import RCDesign
import SwiftUI

/// What to say when something could not be loaded (`docs/native/analysis/02` §1.5).
struct FailureText: Equatable {
    var title: String
    var message: String
    var art = RCArt.error500
    /// Asking again before that makes no sense.
    var waits: Duration?

    /// `object`: "Your Account". `attempts`: how often it failed in a row.
    init(_ error: APIError?, object: String, attempts: Int = 1, isOffline: Bool = false) {
        switch error?.code {
        case _ where isOffline, .offline:
            self.init(title: "Needs a Connection", message: "\(object) loads when you’re back online.", art: .offline)
        case .rateLimited, .fairUseLimit:
            self.init(
                title: "Slow Down a Little", message: "There were a lot of requests from this connection in a short time.",
                waits: error?.retryAfter ?? .seconds(30))
        case .network, .timeout:
            self.init(title: "\(object) Didn’t Load", message: "The connection is slow or broke off. Try again.", art: .offline)
        default:
            self.init(
                title: "\(object) Didn’t Load",
                message: attempts < 2 ? "Trying again usually fixes it." : "Still not working. Try again in a minute.",
                waits: error?.retryAfter)
        }
    }

    init(title: String, message: String, art: RCArt = .error500, waits: Duration? = nil) {
        self.title = title
        self.message = message
        self.art = art
        self.waits = waits
    }
}

/// Signed in, but the server does not answer and nothing about the person is on this device.
struct UnreachableScreen: View {
    let session: any SessionStoreProtocol
    @Environment(\.isOffline) private var isOffline
    @State private var attempts = 1
    @State private var isTrying = false
    /// Until then a 429 asks us to wait.
    @State private var readyAt: Date?

    var body: some View {
        let text = FailureText(session.loadError, object: "Your Account", attempts: attempts, isOffline: isOffline)
        FailurePage(
            overline: text.art == .offline ? nil : text.waits == nil ? "Error on our side" : "Too many requests", title: text.title,
            message: text.message, art: text.art
        ) {
            if let id = session.loadError?.requestID, text.art != .offline { EventID(id: id) }
            TimelineView(.periodic(from: .now, by: 1)) { time in
                let left = readyAt?.timeIntervalSince(time.date) ?? 0
                RCButton(
                    left > 0 ? "Try Again in \(RCCountdown.text(left))" : "Try Again", icon: .retry, size: .large, isLoading: isTrying
                ) { Task { await retry() } }
                .disabled(left > 0)
            }
            RCButton("Sign Out", kind: .text) { Task { await session.signOut() } }
        }
        .onChange(of: session.loadError, initial: true) { wait(text.waits) }
        .onChange(of: isOffline) { if !isOffline { Task { await retry() } } }
    }

    private func wait(_ time: Duration?) { readyAt = time.map { Date.now + TimeInterval($0.components.seconds) } }

    private func retry() async {
        guard !isTrying else { return }
        isTrying = true
        defer { isTrying = false }
        do { try await session.refresh() } catch { attempts += 1 }
    }
}

/// The number to give when somebody writes about the failure.
private struct EventID: View {
    let id: String
    @Environment(\.toasts) private var toasts

    var body: some View {
        let short = String(id.split(separator: "_").last?.prefix(12) ?? "")
        ViewThatFits(in: .horizontal) {
            HStack(spacing: RCSpacing.s8) { parts(short) }
            VStack(spacing: 0) { parts(short) }
        }
    }

    @ViewBuilder private func parts(_ short: String) -> some View {
        Text(verbatim: "Event ID \(short)").rcTextStyle(RCType.moveReview).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
        RCButton("Copy", icon: .copy, kind: .text) {
            UIPasteboard.general.string = id
            toasts?.show("Event ID copied.", kind: .success)
        }
    }
}

/// A page in the middle of the window: the picture, what happened, and the ways on.
struct FailurePage<Ways: View>: View {
    var overline: String?
    let title: String
    let message: String
    var art = RCArt.error500
    @ViewBuilder let ways: Ways
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        GeometryReader { window in
            ScrollView { page.frame(minHeight: window.size.height) }.scrollBounceBehavior(.basedOnSize)
        }
    }

    private var page: some View {
        VStack(spacing: RCSpacing.s16) {
            // No room for a picture on a phone that lies on its side.
            if height == .regular { picture }
            VStack(spacing: RCSpacing.s8) {
                if let overline {
                    Text(verbatim: overline).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                        .lineLimit(2).truncationMode(.middle)
                }
                Text(verbatim: title).rcTextStyle(RCType.emptyPage).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                Text(verbatim: message).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            .multilineTextAlignment(.center)
            ways
        }
        .frame(maxWidth: RCSize.readableMaxWidth)
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s24)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var picture: some View {
        if art.isAvailable {
            art.image.resizable().scaledToFit().frame(width: 160, height: 160).accessibilityHidden(true)
        } else if art == .offline {
            PanelIcon(icon: .offline)
        } else {
            RCFallenKing()
        }
    }
}

/// A link that leads nowhere.
struct NotFoundScreen: View {
    let path: String?
    @Environment(AppModel.self) private var app
    @Environment(\.navigator) private var navigator
    @Environment(\.services) private var services

    var body: some View {
        FailurePage(
            overline: path.map { "404 · \($0)" }, title: "Page Not Found", message: "The link may be old or mistyped.", art: .error404
        ) {
            RCCard(padding: .none) {
                RCStack {
                    RCRow("Search", subtitle: "Positions, legends, players", icon: .search) { navigator.replace(.search) }
                    if services.session.isSignedIn {
                        RCRow("Play", subtitle: "Legend positions, bots, friends, online", icon: .tabPlay) { navigator.switchTab(.play) }
                        RCRow("Mistake Bank", subtitle: "Positions from your own games", icon: .mistakeBank) { navigator.replace(.mistakeBank()) }
                    } else {
                        RCRow("Legends", subtitle: "Famous games, move by move", icon: .tabLearn) { navigator.replace(.legends) }
                        RCRow("Openings", subtitle: "Main lines and their ideas", icon: .moveList) { navigator.replace(.openings) }
                    }
                }
            }
            if services.session.isSignedIn {
                RCButton("Go Home", icon: .tabHome, size: .large) { app.navigator.open(.home) }
            }
            RCButton("Help Center", kind: .text) { navigator.replace(.help) }
        }
        .topBarTitle("Not Found")
    }
}
