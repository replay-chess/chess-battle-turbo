import RCData
import RCDesign
import SwiftUI

/// What the app itself has to say, between the top bar and the screen: planned work, a new version, the connection. It takes
/// room and never lies over the screen.
struct NoticeArea: View {
    /// A tab's first screen: only there the connection and a new version are shown.
    let isRoot: Bool
    let route: AppRoute
    @Environment(AppModel.self) private var app
    @Environment(\.navigator) private var navigator
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        // The words depend on the time.
        TimelineView(.everyMinute) { _ in
            VStack(spacing: 0) {
                if let banner = app.noticeBanner {
                    let close: @MainActor () -> Void = { app.dismiss(banner) }
                    RCBanner(
                        banner.text, kind: banner.kind, style: .bar,
                        dismiss: banner.canDismiss ? close : nil)
                        .accessibilityIdentifier("notice-maintenance")
                }
                if route == .home, let update = app.newVersion {
                    RCBanner(
                        "A new version of ReplayChess is ready.", style: .bar,
                        action: ("Update", { navigator.openSystemURL(update.url) }), dismiss: { app.dismissNewVersion() })
                        .accessibilityIdentifier("notice-update")
                }
                if isRoot {
                    let shows = app.connectivity.isOffline || app.connectivity.isBack
                    Button { navigator.present(.offline) } label: {
                        RCOfflineChip(isOffline: app.connectivity.isOffline)
                            .frame(maxWidth: .infinity, minHeight: shows ? RCSize.touchTarget : 0)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(!app.connectivity.isOffline)
                    .accessibilityHidden(!shows)
                    .accessibilityHint("Shows what works without a connection")
                    .accessibilityIdentifier("offline-chip")
                }
            }
            .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: app.noticeBanner)
            .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: app.connectivity.isOffline || app.connectivity.isBack)
        }
    }
}
