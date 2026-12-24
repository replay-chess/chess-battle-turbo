import RCData
import RCDesign
import SwiftUI

/// Themes with the member's mastery: seven at first, the rest in groups (07 §7.8). In a sheet of the runner, or as the first
/// page of "Puzzles by Theme". It has no scroll view of its own.
struct ThemePicker: View {
    /// Nil: ask the server.
    let themes: [ThemeOption]?
    let selected: String?
    let choose: @MainActor (String) async -> Void
    @State private var load: ScreenLoad<ThemeList>?
    @State private var chosen: String?
    @State private var showsMore = false
    @Environment(\.services) private var services

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            if let options = themes ?? load?.value?.options {
                list(options)
            } else if let load, let failure = LoadFailure(load, "the themes") {
                RCLoadFailure(failure.title, message: failure.message, isOffline: failure.isOffline, wait: failure.wait) { await load.load(fresh: true) }
            } else {
                RCSkeletonGroup { VStack(spacing: 0) { ForEach(0..<7, id: \.self) { _ in RCSkeletonRow() } } }
            }
        }
        .task {
            guard themes == nil else { return }
            let load = load ?? ScreenLoad(services.api) { .themes() }
            self.load = load
            await load.load()
        }
    }

    @ViewBuilder private func list(_ options: [ThemeOption]) -> some View {
        let split = Self.split(options)
        SectionLabel("Theme · your mastery")
        RCCard(padding: .none) { RCStack { ForEach(split.first, content: row) } }
        if !split.groups.isEmpty {
            if showsMore {
                ForEach(split.groups, id: \.title) { group in
                    SectionLabel(group.title).padding(.top, RCSpacing.s4)
                    RCCard(padding: .none) { RCStack { ForEach(group.options, content: row) } }
                }
            } else {
                RCButton("More Themes", kind: .secondary, fills: true) { showsMore = true }
            }
        }
        Text("Puzzles from the Lichess open database (CC0).").rcTextStyle(RCType.caption).foregroundStyle(RCColor.textMuted)
    }

    private func row(_ option: ThemeOption) -> some View {
        Button {
            guard chosen == nil else { return }
            chosen = option.key
            Task {
                await choose(option.key)
                chosen = nil
            }
        } label: {
            HStack(spacing: RCSpacing.s12) {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    HStack {
                        Text(verbatim: option.label).rcTextStyle(RCType.button).foregroundStyle(option.available > 0 ? RCColor.text : RCColor.textDisabled)
                        Spacer(minLength: RCSpacing.s8)
                        if chosen == option.key { RCSpinner(size: 16) } else {
                            Text(verbatim: option.pct.map { "\($0)%" } ?? "New").rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                        }
                    }
                    if option.pct != nil { RCProgressBar(Double(option.pct ?? 0) / 100, height: 3, label: option.label) }
                    Text(verbatim: Self.note(option)).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                }
                if option.key == selected { RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.accent) }
            }
            .padding(.horizontal, RCSpacing.cardPaddingCompact)
            .padding(.vertical, RCSpacing.s8)
            .frame(minHeight: RCSize.rowSettings)
            .background(option.key == selected ? RCColor.accentSelection : .clear, ignoresSafeAreaEdges: [])
        }
        .buttonStyle(.rcCard)
        .disabled(option.available == 0 || (chosen != nil && chosen != option.key))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(option.label), \(option.pct.map { "\($0) percent" } ?? "new"), \(Self.note(option))")
        .accessibilityAddTraits(option.key == selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("theme-\(option.key)")
    }

    static func note(_ option: ThemeOption) -> String {
        option.available == 0
            ? "No puzzles at your level yet" : option.attempts == 0 ? "Not tried yet" : "\(option.attempts) \(TrainText.plural(option.attempts, "puzzle")) tried"
    }

    struct Group: Equatable {
        var title: String
        var options: [ThemeOption]
    }

    /// The recommended ones first, then the server's order: seven rows, then the rest by group.
    static func split(_ options: [ThemeOption]) -> (first: [ThemeOption], groups: [Group]) {
        let sorted = options.filter(\.recommended) + options.filter { !$0.recommended }
        let rest = Array(sorted.dropFirst(7))
        let groups: [(String, [ThemeOption.Group])] = [
            ("Tactics", [.tactics, .material, .special, .recommended, .unknown]), ("Mates", [.mates]), ("Endgames", [.endgames]), ("Defence", [.defence]),
        ]
        return (
            Array(sorted.prefix(7)),
            groups.compactMap { title, kinds in
                let found = rest.filter { kinds.contains($0.group) }
                return found.isEmpty ? nil : Group(title: title, options: found)
            }
        )
    }
}
