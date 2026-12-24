import RCData
import RCDesign
import SwiftUI

/// `.settings(.training)` (`11` §5.6).
struct TrainingSettings: View {
    @Environment(\.services) private var services
    @Environment(\.toasts) private var toasts
    @State private var model: TrainingModel?

    var body: some View {
        SettingsPage {
            if let model {
                switch model.state {
                case .loading:
                    RCSkeletonGroup { VStack(spacing: RCSpacing.s16) { ForEach(0..<6, id: \.self) { _ in RCSkeleton(height: 64) } } }
                case .failed:
                    RCErrorState("Couldn't Load Your Training Plan", message: "Check your connection and try again.", style: .card) { await model.load() }
                case .loaded:
                    plan(model)
                    if model.showsWeakness { WeaknessScope(model: model) }
                }
            }
        }
        .settingsTitle(SettingsSection.training.pageTitle)
        .topBarTrailing { SavedMark(isShown: model?.showsSaved == true) }
        .task {
            let model = self.model ?? TrainingModel(services: services)
            model.say = { text, isGood in toasts?.show(text, kind: isGood ? .success : .error) }
            self.model = model
            await model.load()
        }
    }

    private func plan(_ model: TrainingModel) -> some View {
        SettingsGroup("Daily Mistake Bank") {
            SettingsChoice(
                "Positions per day", note: "How many saved mistakes your daily session asks for.", options: TrainingModel.caps,
                selection: model.binding(\.bankDailyCap), name: String.init)
            VStack(alignment: .leading, spacing: 0) {
                SettingsChoice(
                    "New positions per day", note: "New mistakes join slowly so reviews don't pile up.", options: TrainingModel.newCounts,
                    selection: model.binding(\.newPerDay), name: String.init)
                if let problem = model.capProblem {
                    Text(verbatim: problem).rcTextStyle(RCType.ui).foregroundStyle(RCColor.bad).padding(.bottom, RCSpacing.s12)
                }
            }
            hour("New batch arrives at", "Cards that are due tomorrow become available at this time.", TrainingModel.releaseHours,
                model.binding(\.releaseHour))
            hour("Your day starts at", "Practice after midnight counts for the previous day until then.", TrainingModel.dayStarts,
                model.binding(\.dayStartHour))
            SettingsSwitch(
                "Grade for me", note: "Applies the suggested grade after each puzzle. You can still change it.", isOn: model.binding(\.autoGrade))
            TimeZoneRow(selection: model.binding(\.timeZone))
        }
    }

    private func hour(_ title: String, _ note: String, _ hours: [Int], _ selection: Binding<Int>) -> some View {
        SettingsRow(title, note: note) {
            RCSelect(hours, selection: selection, title: SettingsSummary.hour).frame(minWidth: 112).accessibilityLabel(title)
        }
    }
}

extension TrainingModel {
    fileprivate func binding<Value>(_ path: WritableKeyPath<TrainingPlan, Value>) -> Binding<Value> {
        Binding { self.prefs[keyPath: path] } set: { value in self.change { $0[keyPath: path] = value } }
    }
}

private struct WeaknessScope: View {
    @Bindable var model: TrainingModel

    var body: some View {
        SettingsGroup("Weakness profile") {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                SettingsWords("Time controls", note: "Which of your games the profile is made from.")
                RCFlow(spacing: RCSpacing.s8, rowSpacing: RCSpacing.s8) {
                    ForEach(WeaknessProfile.Speed.allCases, id: \.self) { speed in
                        RCChip(speed.rawValue.capitalized, isOn: model.speeds.contains(speed)) { model.toggle(speed) }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, RCSpacing.s12)
            SettingsChoice("Look back", options: [3, 6, 12], selection: $model.months) { "\($0) months" }
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                if !model.scopeLabel.isEmpty {
                    Text(verbatim: "Now: \(model.scopeLabel)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                }
                TimelineView(.periodic(from: .now, by: 20)) { _ in
                    VStack(alignment: .leading, spacing: RCSpacing.s8) {
                        RCButton("Update Profile", kind: .secondary, isLoading: model.isRecomputing, loadingTitle: "Updating…") {
                            Task { await model.recompute() }
                        }
                        .disabled(model.cooldown != nil)
                        if let note = model.cooldown ?? model.recomputeNote {
                            Text(verbatim: note).rcTextStyle(RCType.ui)
                                .foregroundStyle(model.cooldown == nil ? RCColor.good : RCColor.textSoft)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, RCSpacing.s12)
        }
    }
}

/// The zone of the plan, a search for another one, and the device's own with one tap.
struct TimeZoneRow: View {
    @Binding var selection: String
    @State private var isChoosing = false

    var body: some View {
        let device = TimeZone.current.identifier
        VStack(alignment: .leading, spacing: 0) {
            SettingsRow("Time zone", note: "Used for your daily batch, streak and reminders.") {
                RCButton(TimeZones.city(selection), trailingIcon: .disclosure, kind: .secondary) { isChoosing = true }
                    .accessibilityLabel("Time zone, \(TimeZones.city(selection))")
            }
            if !TimeZones.isSameClock(device, selection) {
                RCButton("Use This Device's Zone (\(TimeZones.city(device)))", kind: .text) { selection = device }
                    .padding(.bottom, RCSpacing.s8)
            }
        }
        .rcSheet(isPresented: $isChoosing, title: "Time zone", height: .large) {
            TimeZoneList(selection: selection) {
                selection = $0
                isChoosing = false
            }
        }
    }
}

private struct TimeZoneList: View {
    let selection: String
    let choose: @MainActor (String) -> Void
    @State private var query = ""
    @State private var zones: [TimeZones.Zone] = []

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            RCSearchField("City or UTC offset", text: $query)
            let found = TimeZones.search(query, in: zones)
            if found.isEmpty, !zones.isEmpty {
                Text(verbatim: "No time zone matches “\(query)”.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
                    .padding(.vertical, RCSpacing.s16)
            }
            LazyVStack(spacing: 0) {
                ForEach(found) { zone in
                    RCMenuRow(zone.city, note: "\(zone.region) · \(zone.offset)", isOn: zone.id == selection) { choose(zone.id) }
                }
            }
        }
        .task { zones = TimeZones.all() }
    }
}
