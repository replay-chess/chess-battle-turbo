import RCData
import RCDesign
import SwiftUI
import UIKit

/// The app's own question before the system's one (`docs/native/analysis/11` §7.3). The system asks once in the life of an
/// app, so nothing else in the app may lead to its question.
struct NotificationPanel: View {
    @Environment(AppModel.self) private var app
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var reminder = true
    @State private var challenges = true
    @State private var tournaments = true
    @State private var isWaiting = false
    @State private var hasFailed = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if services.push.permission == .denied { blocked } else { question }
        }
        .padding(.top, RCSpacing.s4)
        // Switched on in the system's Settings while this waits.
        .onChange(of: services.push.permission) { before, now in
            if before == .denied, now == .allowed { turnOn() }
        }
    }

    // MARK: The question

    @ViewBuilder private var question: some View {
        let time = services.prefs.value.notifications.reminderTime
        if RCArt.notifPermission.isAvailable { SystemArt(art: .notifPermission) } else { PanelIcon(icon: .settingsNotifications) }
        Text("Get a Nudge When Mistakes Are Due").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text)
            .accessibilityAddTraits(.isHeader)
        Text("One reminder a day at most, plus the things you pick. Your phone asks for permission next.")
            .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        example(time)
        VStack(spacing: 0) {
            RCSwitchRow("Daily training reminder", note: "Every day at \(time)", isOn: $reminder)
            RCRule()
            RCSwitchRow("Challenges from friends", note: "When someone sends you a link", isOn: $challenges)
            if services.session.flag("tournaments-v3") {
                RCRule()
                RCSwitchRow("Tournament starts", note: "5 minutes before an event you joined", isOn: $tournaments)
            }
        }
        .padding(.horizontal, -RCSpacing.sheetPadding)
        .disabled(isWaiting)
        if hasFailed {
            Text("Push couldn’t be turned on. Try again in a moment.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.bad)
        }
        EqualButtons {
            RCButton("Not Now", kind: .secondary, fills: true) {
                app.notificationAsk.refused(now: services.clock.now)
                navigator.dismiss()
            }
            .disabled(isWaiting)
            RCButton("Turn On", fills: true, isLoading: isWaiting, action: turnOn)
        }
    }

    /// What such a notification looks like.
    private func example(_ time: String) -> some View {
        HStack(spacing: RCSpacing.s12) {
            RCBrand.small.view(size: RCSize.brandRail).foregroundStyle(RCColor.text)
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: "ReplayChess · \(time)").rcTextStyle(RCType.uiStrong).foregroundStyle(RCColor.text)
                Text("6 mistakes are due. About 4 minutes.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
            }
        }
        .padding(RCSpacing.cardPaddingCompact)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RCColor.fill, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Example: 6 mistakes are due. About 4 minutes.")
    }

    private func turnOn() {
        guard !isWaiting else { return }
        (isWaiting, hasFailed) = (true, false)
        Task {
            let permission = await services.push.enable()
            isWaiting = false
            // Denied: the panel shows what to do now.
            guard permission == .allowed else { return hasFailed = permission == .notDetermined }
            let (reminder, challenges) = (reminder, challenges)
            let tournaments = services.session.flag("tournaments-v3") ? tournaments : nil
            services.prefs.update { prefs in
                prefs.notifications[.mistakesDue].push = reminder
                prefs.notifications[.challenge].push = challenges
                if let tournaments { prefs.notifications[.tournamentStart].push = tournaments }
            }
            let text = NotificationAsk.confirmation(next: reminder ? services.push.nextReminderAt : nil, now: services.clock.now)
            let change = RCToast.Action("Change") { [navigator] in navigator.push(.settings(.notifications)) }
            app.toasts.show(RCToast(text, kind: .success, action: change, id: "reminders", seconds: RCToast.Kind.achievement.duration))
            navigator.dismiss()
        }
    }

    // MARK: Denied

    @ViewBuilder private var blocked: some View {
        PanelIcon(icon: .settingsNotifications)
        Text("Notifications Are Blocked").rcTextStyle(RCType.heading).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
        Text("Your phone blocks notifications from ReplayChess. Allow them in Settings, then come back. Everything else works without them.")
            .rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        EqualButtons {
            RCButton("Done", kind: .secondary, fills: true) { navigator.dismiss() }
            RCButton("Open Settings", fills: true) {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { navigator.openSystemURL(url) }
            }
        }
    }
}
