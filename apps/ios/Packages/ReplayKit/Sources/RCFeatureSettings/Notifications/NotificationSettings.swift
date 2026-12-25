import RCData
import RCDesign
import SwiftUI

/// `.settings(.notifications)` (`11` §7).
struct NotificationSettings: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var model: NotificationModel?

    var body: some View {
        SettingsPage {
            if let model {
                VStack(spacing: RCSpacing.s12) {
                    PushBanner(model: model)
                    if let zones = model.zoneQuestion { ZoneBanner(zones: zones, model: model) }
                }
                table(model)
                reminder(model)
            }
        }
        .settingsTitle(SettingsSection.notifications.pageTitle)
        .showsPreferencesSync()
        .task {
            let model = self.model ?? NotificationModel(services: services)
            self.model = model
            await model.load()
        }
    }

    // MARK: - What about, and how

    private func table(_ model: NotificationModel) -> some View {
        let isLarge = textSize.isAccessibilitySize
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Text(verbatim: "Notify me about").frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                if !isLarge {
                    Text(verbatim: "Push").frame(width: Self.column).accessibilityHidden(true)
                    Text(verbatim: "Email").frame(width: Self.column).accessibilityHidden(true)
                }
            }
            .rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).padding(.bottom, RCSpacing.s4)
            RCStack {
                ForEach(model.channels, id: \.self) { key in
                    let push = Binding { model.canPush && channel(key).push } set: { on in services.prefs.update { $0.notifications[key].push = on } }
                    let email = Binding { channel(key).email } set: { on in services.prefs.update { $0.notifications[key].email = on } }
                    if isLarge {
                        VStack(alignment: .leading, spacing: RCSpacing.s4) {
                            SettingsWords(key.title, note: key.note)
                            labelled("Push", push).disabled(!model.canPush).accessibilityLabel("\(key.title) by push")
                            labelled("Email", email).accessibilityLabel("\(key.title) by email")
                        }
                        .padding(.vertical, RCSpacing.s12)
                    } else {
                        HStack(spacing: 0) {
                            SettingsWords(key.title, note: key.note).frame(maxWidth: .infinity, alignment: .leading)
                            toggle("\(key.title) by push", push).disabled(!model.canPush)
                            toggle("\(key.title) by email", email)
                        }
                        .padding(.vertical, RCSpacing.s8)
                        .frame(minHeight: RCSize.rowSwitch)
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func channel(_ key: NotificationPreferences.ChannelKey) -> NotificationPreferences.Channel {
        services.prefs.value.notifications[key]
    }

    private func toggle(_ label: String, _ isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) { EmptyView() }.toggleStyle(.rcSwitch).labelsHidden().accessibilityLabel(label)
            .frame(width: Self.column).frame(minHeight: RCSize.touchTarget)
    }

    private func labelled(_ title: String, _ isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) { Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(RCColor.text) }.toggleStyle(.rcSwitch)
            .frame(minHeight: RCSize.touchTarget)
    }

    // MARK: - Reminder

    private func reminder(_ model: NotificationModel) -> some View {
        let prefs = services.prefs
        return SettingsGroup("Daily training reminder") {
            VStack(alignment: .leading, spacing: 0) {
                SettingsRow("Remind me at", note: "Only when you have mistakes due") {
                    RCSelect(NotificationModel.times(with: prefs.value.notifications.reminderTime), selection: prefs.binding(\.notifications.reminderTime)) { $0 }
                        .frame(minWidth: 112).accessibilityLabel("Remind me at")
                }
                if let zone = model.zone {
                    HStack(spacing: 0) {
                        Text(verbatim: "In \(TimeZones.city(zone)) time").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        RCButton("Change", kind: .text) { navigator.push(.settings(.training)) }.accessibilityLabel("Change your time zone")
                    }
                }
            }
            SettingsSwitch(
                "Quiet hours", note: "22:00 to 08:00, nothing but tournament starts", isOn: prefs.binding(\.notifications.quietHoursEnabled))
        }
    }

    private static let column: CGFloat = 60
}

private struct PushBanner: View {
    let model: NotificationModel
    @Environment(\.navigator) private var navigator

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
                icon.scaled(size: RCSize.iconControl).foregroundStyle(look.icon).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2.8 }
                Text(verbatim: text).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            RCFlow(spacing: RCSpacing.s8, rowSpacing: RCSpacing.s8) { buttons }
            if let note = model.testNote { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
        }
        .padding(RCSpacing.s12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(look.ground, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(look.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("push-\(model.push)")
    }

    @ViewBuilder private var buttons: some View {
        switch model.push {
        case .off:
            RCButton("Enable Push", isLoading: model.isAsking, loadingTitle: "Waiting for your answer…") { Task { await model.enable() } }
        case .failed: RCButton("Try Again", isLoading: model.isAsking, loadingTitle: "One moment…") { Task { await model.enable() } }
        case .on:
            RCButton("Send a Test", kind: .secondary, isLoading: model.isTesting, loadingTitle: "Sending…") { Task { await model.test() } }
            RCButton("Turn Off", kind: .text) { Task { await model.disable() } }
        case .denied:
            #if os(iOS)
            RCButton("Open Settings", kind: .secondary) {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { navigator.openSystemURL(url) }
            }
            #endif
        }
    }

    private var text: String {
        switch model.push {
        case .off: "Push is off on this device. Turn it on to hear when a challenge or tournament starts."
        case .on: "Push is on for this device. Other devices keep their own setting."
        case .denied: "Notifications are off for ReplayChess in your device's settings. Email still works."
        case .failed: "Push couldn't be turned on. Try again in a moment. Email still works."
        }
    }

    private var icon: RCIcon {
        switch model.push {
        case .off: .settingsNotifications
        case .on: .statusGood
        case .denied, .failed: .statusWarn
        }
    }

    private var look: (icon: Color, ground: Color, border: Color) {
        switch model.push {
        case .off: (RCColor.text, RCColor.surface, RCColor.borderStrong)
        case .on: (RCColor.good, RCColor.goodBackground, RCColor.goodBorder)
        case .denied, .failed: (RCColor.warn, RCColor.warnBackground, RCColor.warnBorder)
        }
    }
}

private struct ZoneBanner: View {
    let zones: NotificationModel.ZoneQuestion
    let model: NotificationModel

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "Your device is in \(TimeZones.city(zones.device)) time. Reminders use \(TimeZones.city(zones.stored)) time.")
                .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
            RCFlow(spacing: RCSpacing.s8, rowSpacing: RCSpacing.s8) {
                RCButton("Use \(TimeZones.city(zones.device))", kind: .secondary, isLoading: model.isMovingZone) { Task { await model.useDeviceZone() } }
                RCButton("Keep \(TimeZones.city(zones.stored))", kind: .text) { model.keepZone() }
            }
            if let problem = model.zoneProblem { Text(verbatim: problem).rcTextStyle(RCType.ui).foregroundStyle(RCColor.bad) }
        }
        .padding(RCSpacing.s12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .contain)
    }
}

extension NotificationPreferences.ChannelKey {
    var title: String {
        switch self {
        case .challenge: "Challenges from friends"
        case .tournamentStart: "Tournament starting"
        case .tournamentNew: "New tournaments"
        case .reviewReady: "Your review is ready"
        case .mistakesDue: "Mistakes due today"
        case .weeklyProgress: "Weekly progress"
        case .productNews: "Product news"
        }
    }

    var note: String {
        switch self {
        case .challenge: "When a friend accepts your challenge link"
        case .tournamentStart: "Five minutes before a tournament you joined"
        case .tournamentNew: "When a new arena is announced"
        case .reviewReady: "The coach finished a long game"
        case .mistakesDue: "At your reminder time"
        case .weeklyProgress: "Sunday summary of your games"
        case .productNews: "New legends and features, about once a month"
        }
    }
}
