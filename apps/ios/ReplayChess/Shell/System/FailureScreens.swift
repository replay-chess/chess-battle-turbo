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
        ScrollView {
            TimelineView(.periodic(from: .now, by: 1)) { time in
                let left = readyAt?.timeIntervalSince(time.date) ?? 0
                VStack(spacing: 0) {
                    RCEmptyState(
                        text.title, message: text.message, icon: text.art == .offline ? .offline : .statusWarn, art: text.art,
                        primary: .init(left > 0 ? "Try Again in \(RCCountdown.text(left))" : "Try Again", icon: .retry, isLoading: isTrying) {
                            if left <= 0 { Task { await retry() } }
                        },
                        link: .init("Sign Out") { Task { await session.signOut() } })
                    if let id = session.loadError?.requestID, !text.isAboutConnection {
                        Text(verbatim: "Event ID \(id.prefix(8))").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                            .textSelection(.enabled)
                    }
                }
            }
            .containerRelativeFrame(.vertical, alignment: .center) { height, _ in height }
        }
        .scrollBounceBehavior(.basedOnSize)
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

extension FailureText {
    fileprivate var isAboutConnection: Bool { art == .offline }
}

/// A link that leads nowhere.
struct NotFoundScreen: View {
    let path: String?
    @Environment(\.navigator) private var navigator
    @Environment(\.services) private var services

    var body: some View {
        ScrollView {
            VStack(spacing: RCSpacing.s16) {
                RCEmptyState(
                    "Page Not Found", message: "The link may be old or mistyped.", icon: .search, art: .error404,
                    primary: services.session.isSignedIn ? .init("Go Home", icon: .tabHome) { navigator.switchTab(.home) } : nil,
                    link: .init("Search ReplayChess") { navigator.replace(.search) })
                if let path {
                    Text(verbatim: "404 · \(path)").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                        .lineLimit(2).truncationMode(.middle).padding(.horizontal, RCSpacing.screenMargin)
                }
            }
            .containerRelativeFrame(.vertical, alignment: .center) { height, _ in height }
        }
        .scrollBounceBehavior(.basedOnSize)
        .topBarTitle("Not Found")
    }
}
