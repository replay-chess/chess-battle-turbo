import RCData
import RCDesign
import SwiftUI

/// The whole service is closed for planned work (`docs/native/analysis/11` §12). What works without the server stays
/// reachable. When the work is over the app comes back by itself: `RootScreen` follows the notice.
struct MaintenanceScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.scenePhase) private var phase
    @State private var saved = SavedThings()

    private static let asksEvery = Duration.seconds(15)
    private static let announcesEvery = 5

    var body: some View {
        // The notice can be gone a moment before the screen is.
        if let notice = services.system.notice {
            SystemPage {
                TimelineView(.periodic(from: .now, by: 1)) { _ in page(notice, now: services.clock.now) }
            }
            .task(id: app.canUseOffline) { saved = await SavedThings(services) }
        }
    }

    @ViewBuilder private func page(_ notice: SystemNotice, now: Date) -> some View {
        let left = notice.endsAt.timeIntervalSince(now)
        VStack(alignment: .leading, spacing: RCSpacing.s16) {
            SystemArt(art: .maintenance)
            RCTag("Scheduled maintenance", size: .medium, icon: .maintenance)
            Text("ReplayChess Is Getting an Upgrade").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: lead(notice)).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            if left > 0 { countdown(notice, now: now, left: left) } else { overrun(notice) }
            if app.canUseOffline { stillWorks }
            if let status = notice.statusURL {
                RCButton("Status Page", trailingIcon: .externalLink, kind: .secondary) { navigator.openSystemURL(status) }
            }
        }
        .task(id: left <= 0 && phase == .active) {
            guard left <= 0, phase == .active else { return }
            while (try? await Task.sleep(for: Self.asksEvery)) != nil { await services.system.refresh() }
        }
        .onChange(of: Int(max(0, left)) / 60) { _, minutes in
            guard minutes > 0, minutes % Self.announcesEvery == 0 else { return }
            AccessibilityNotification.Announcement("About \(minutes) minutes until we’re back").post()
        }
    }

    private func lead(_ notice: SystemNotice) -> String {
        [notice.message, NoticeText.backAround(notice), "Nothing you’ve played or saved is affected."].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func countdown(_ notice: SystemNotice, now: Date, left: TimeInterval) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                Text(verbatim: NoticeText.left(left)).rcTextStyle(RCType.statNumber).foregroundStyle(RCColor.text)
                Text("until we’re back").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
            }
            .accessibilityElement()
            .accessibilityLabel("Time until we are back: \(Int((left / 60).rounded(.up))) minutes")
            RCProgressBar(NoticeText.share(notice, now: now), label: "Maintenance")
        }
    }

    private func overrun(_ notice: SystemNotice) -> some View {
        Text(
            notice.statusURL == nil
                ? "Taking longer than planned. We’ll be back shortly." : "Taking longer than planned. Check the status page."
        )
        .rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
    }

    private var stillWorks: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text("Still works on this device").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            SavedRows(saved: saved, open: app.useOffline)
        }
    }
}

extension SystemNotice {
    var statusURL: URL? { statusUrl.flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil } }
}
