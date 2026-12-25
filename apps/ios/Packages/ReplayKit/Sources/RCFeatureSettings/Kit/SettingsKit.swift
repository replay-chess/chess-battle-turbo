import RCData
import RCDesign
import SwiftUI

/// The parts that every page of Settings is made of (`11` §5.1, boards `V4Settings…`).
enum SettingsLayout {
    /// A page of text and switches does not become wider than this on a tablet.
    static let pageWidth: CGFloat = 600
    /// From here on the list and the open page stand side by side.
    static let splitWidth: CGFloat = 860
    static let listWidth: CGFloat = 340
}

/// One page: scrolls, keeps a readable width, and says in the top bar what became of the last change.
struct SettingsPage<Content: View>: View {
    private let spacing: CGFloat
    private let content: Content

    init(spacing: CGFloat = RCSpacing.s24, @ViewBuilder content: () -> Content) {
        self.spacing = spacing
        self.content = content()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing) { content }
                .frame(maxWidth: SettingsLayout.pageWidth, alignment: .leading)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.top, RCSpacing.s12)
                .padding(.bottom, RCSpacing.s32)
                .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }
}

/// Rows under a mono label with hairlines between them.
struct SettingsGroup<Content: View>: View {
    private let title: String
    private let note: String?
    private let content: Content

    init(_ title: String, note: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.note = note
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s4) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            RCStack { content }
            if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).padding(.top, RCSpacing.s4) }
        }
        .accessibilityElement(children: .contain)
    }
}

/// A title with a note, and something at its right end. In very large text the end goes below.
struct SettingsRow<End: View>: View {
    private let title: String
    private let note: String?
    private let isDanger: Bool
    private let end: End
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ title: String, note: String? = nil, isDanger: Bool = false, @ViewBuilder end: () -> End) {
        self.title = title
        self.note = note
        self.isDanger = isDanger
        self.end = end()
    }

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s12))
        layout {
            SettingsWords(title, note: note, isDanger: isDanger).frame(maxWidth: .infinity, alignment: .leading)
            end.fixedSize(horizontal: !textSize.isAccessibilitySize, vertical: false)
        }
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.rowSwitch)
        .accessibilityElement(children: .contain)
    }
}

struct SettingsWords: View {
    private let title: String
    private let note: String?
    private let isDanger: Bool

    init(_ title: String, note: String? = nil, isDanger: Bool = false) {
        self.title = title
        self.note = note
        self.isDanger = isDanger
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            Text(verbatim: title).rcTextStyle(RCType.body).foregroundStyle(isDanger ? RCColor.bad : RCColor.text)
            if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

/// A switch at the edges of the page.
struct SettingsSwitch: View {
    private let title: String
    private let note: String?
    @Binding private var isOn: Bool

    init(_ title: String, note: String? = nil, isOn: Binding<Bool>) {
        self.title = title
        self.note = note
        _isOn = isOn
    }

    var body: some View { RCSwitchRow(title, note: note, isOn: $isOn).padding(.horizontal, -RCSpacing.screenMargin) }
}

/// Two to four answers under their question. In very large text they are a menu, because the words do not fit side by side.
struct SettingsChoice<Option: Hashable>: View {
    private let title: String
    private let note: String?
    private let options: [Option]
    @Binding private var selection: Option
    private let name: (Option) -> String
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ title: String, note: String? = nil, options: [Option], selection: Binding<Option>, name: @escaping (Option) -> String) {
        self.title = title
        self.note = note
        self.options = options
        _selection = selection
        self.name = name
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            SettingsWords(title, note: note)
            Group {
                if textSize.isAccessibilitySize {
                    RCSelect(options, selection: $selection, title: name)
                } else {
                    RCSegmented(options, selection: $selection, title: name)
                }
            }
            .accessibilityLabel(title)
        }
        .padding(.vertical, RCSpacing.s12)
        .accessibilityElement(children: .contain)
    }
}

/// "SAVED" in the top bar, for a moment after a change arrived.
struct SavedMark: View {
    let isShown: Bool
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if isShown {
                Text(verbatim: "Saved").rcTextStyle(RCType.tag).foregroundStyle(RCColor.good).padding(.trailing, RCSpacing.s8)
                    .transition(.opacity)
            }
        }
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: isShown)
    }
}

extension View {
    /// For the pages whose controls write `Preferences`: the mark in the bar, and a line when the change waits on this
    /// device.
    func showsPreferencesSync() -> some View { modifier(PreferencesSyncMark()) }

    /// The heading of a page beside the list, where the bar belongs to both.
    func settingsTitle(_ title: String) -> some View { modifier(SettingsTitle(title: title)) }
}

private struct PreferencesSyncMark: ViewModifier {
    @Environment(\.services) private var services

    func body(content: Content) -> some View {
        let prefs = services.prefs
        content
            .topBarTrailing { SavedMark(isShown: prefs.sync == .saved) }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if prefs.sync == .failed {
                    RCBanner(
                        "Your change is kept on this device and will be sent later.", title: "Couldn't sync.", kind: .warn, style: .bar,
                        action: ("Retry", { prefs.retrySync() }))
                }
            }
    }
}

private struct SettingsTitle: ViewModifier {
    let title: String
    @Environment(\.settingsIsSplit) private var isSplit

    func body(content: Content) -> some View { if isSplit { content } else { content.topBarTitle(title) } }
}

private struct SettingsIsSplitKey: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
    /// The page stands beside the list of sections.
    var settingsIsSplit: Bool {
        get { self[SettingsIsSplitKey.self] }
        set { self[SettingsIsSplitKey.self] = newValue }
    }
}

extension PreferencesStoreProtocol {
    /// A control's binding to one preference.
    ///
    ///     prefs.binding(\.board.theme)
    func binding<Value>(_ path: WritableKeyPath<Preferences, Value> & Sendable) -> Binding<Value> where Value: Sendable {
        Binding { self.value[keyPath: path] } set: { value in self.update { $0[keyPath: path] = value } }
    }
}

extension RCType {
    /// The name of a row or a card: like the title of a page, and it grows with the person's text size.
    static let rowTitle = RCType.buttonAuth
}
