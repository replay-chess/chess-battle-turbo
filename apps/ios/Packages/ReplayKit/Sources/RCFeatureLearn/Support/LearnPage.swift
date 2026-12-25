import Network
import RCData
import RCDesign
import SwiftUI

private struct LearnWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

extension EnvironmentValues {
    /// How wide the page is, without the rail of a tablet. 0 before the first layout.
    var learnWidth: CGFloat {
        get { self[LearnWidthKey.self] }
        set { self[LearnWidthKey.self] = newValue }
    }
}

/// A Learn screen that scrolls: pull to refresh, a tap on the current tab goes to the top, and the main action stays at the
/// bottom.
struct LearnPage<Content: View, Bottom: View>: View {
    private let refresh: (@MainActor () async -> Void)?
    private let scrollsToTop: AnyHashable
    private let searching: AnyHashable?
    private let content: Content
    private let bottom: Bottom
    @Environment(\.tabReselectCount) private var reselected
    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var width: CGFloat = 0
    private static var top: String { "top" }

    /// `scrollsToTop`: when it changes, the page goes to its top. `searching`: what a search on this page shows now; when it
    /// changes, the view with `searchAnchor()` stands at the top, so that the results have the room above the keyboard.
    init(
        scrollsToTop: AnyHashable = 0, searching: AnyHashable? = nil, refresh: (@MainActor () async -> Void)? = nil, @ViewBuilder content: () -> Content,
        @ViewBuilder bottom: () -> Bottom = { EmptyView() }
    ) {
        self.scrollsToTop = scrollsToTop
        self.searching = searching
        self.refresh = refresh
        self.content = content()
        self.bottom = bottom()
    }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id(Self.top)
                    content
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollDismissesKeyboard(.immediately)
            .modifier(Refresh(run: refresh))
            .onChange(of: reselected) { toTop(reader) }
            .onChange(of: scrollsToTop) { toTop(reader) }
            .onChange(of: searching) { if searching != nil { reader.scrollTo(SearchAnchor.id, anchor: .top) } }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .environment(\.learnWidth, width)
    }

    private func toTop(_ reader: ScrollViewProxy) {
        withAnimation(RCMotion.fade.animation(reduceMotion: reduceMotion)) { reader.scrollTo(Self.top, anchor: .top) }
    }
}

private enum SearchAnchor {
    static let id = "search"
}

private struct Refresh: ViewModifier {
    let run: (@MainActor () async -> Void)?
    func body(content: Content) -> some View {
        // A task of its own: SwiftUI may cancel the one of the gesture when the page changes, and the answer would be lost.
        if let run { content.refreshable { await Task { await run() }.value } } else { content }
    }
}

/// The main action of a page, always in reach. Buttons stand below each other when the text is very large.
struct LearnActions<Content: View>: View {
    private let note: String?
    private let content: Content
    @Environment(\.dynamicTypeSize) private var textSize

    init(note: String? = nil, @ViewBuilder content: () -> Content) {
        self.note = note
        self.content = content()
    }

    var body: some View {
        VStack(spacing: RCSpacing.s8) {
            LearnButtons { content }
            if let note, !textSize.isAccessibilitySize {
                Text(verbatim: note).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: Self.maxWidth)
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s12)
        .frame(maxWidth: .infinity)
        .background(RCColor.bg, ignoresSafeAreaEdges: .bottom)
        .overlay(alignment: .top) { RCRule() }
        .toastsStayAbove()
    }

    private static var maxWidth: CGFloat { 640 }
}

/// Tells the toasts how tall this bar is.
private struct ToastsStayAbove: ViewModifier {
    @State private var height: CGFloat = 0
    func body(content: Content) -> some View {
        content.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }.rcToastInset(height)
    }
}

extension View {
    /// The search field of a `LearnPage`.
    func searchAnchor() -> some View {
        // The anchor begins a little above the field, to keep it clear of the bar. Not enough on the root of the tab: there the
        // field still ends right at the rule under the sections (seen on iOS 27.3).
        padding(.top, RCSpacing.s12).id(SearchAnchor.id).padding(.top, -RCSpacing.s12)
    }

    /// For a bar at the bottom of a screen.
    func toastsStayAbove() -> some View { modifier(ToastsStayAbove()) }
}

/// Two or three buttons beside each other, in very large text below each other.
struct LearnButtons<Content: View>: View {
    private let content: Content
    @Environment(\.dynamicTypeSize) private var textSize

    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        let layout =
            textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        layout { content }
    }
}

/// Two short facts at both ends of a line, in very large text below each other.
struct LearnEnds<Leading: View, Trailing: View>: View {
    var alignment = VerticalAlignment.firstTextBaseline
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        if textSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: RCSpacing.s4) {
                leading
                trailing
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(alignment: alignment, spacing: RCSpacing.s12) {
                leading
                Spacer(minLength: 0)
                trailing
            }
        }
    }
}

/// Cards in one column on a phone and in up to four on a tablet.
struct LearnGrid<Content: View>: View {
    private let content: Content
    private let limit: Int?
    @ScaledMetric(relativeTo: .body) private var minimum: CGFloat = 232
    @Environment(\.learnWidth) private var width

    /// `limit`: at most this many columns, so that a short list leaves no card alone in the last row.
    init(minimum: CGFloat = 232, limit: Int? = nil, @ViewBuilder content: () -> Content) {
        _minimum = ScaledMetric(wrappedValue: minimum, relativeTo: .body)
        self.limit = limit
        self.content = content()
    }

    private var columns: [GridItem] {
        guard let limit else { return [GridItem(.adaptive(minimum: minimum), spacing: RCSpacing.s8, alignment: .top)] }
        let count = max(1, min(limit, Int((width - 2 * RCSpacing.screenMargin) / minimum)))
        return Array(repeating: GridItem(.flexible(), spacing: RCSpacing.s8, alignment: .top), count: count)
    }

    var body: some View {
        LazyVGrid(columns: columns, spacing: RCSpacing.s8) { content }
    }
}

/// The overline above a block of the page.
struct LearnOverline: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(verbatim: text.wrapped).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
    }
}

/// "You’re offline": the page shows what is on the device.
struct OfflineNote: View {
    let retry: @MainActor () async -> Void

    var body: some View {
        RCBanner(
            "This page still works. Playing and opening new pages need a connection.", title: "You’re offline", kind: .warn, style: .bar,
            action: ("Try Again", { Task { await retry() } }))
        .onReconnect(retry)
    }
}

extension View {
    /// Runs when the device has a connection again, while this view shows.
    func onReconnect(_ run: @escaping @MainActor () async -> Void) -> some View {
        task {
            var wasOnline = true
            for await path in NWPathMonitor() {
                let isOnline = path.status == .satisfied
                // A task of its own: the answer may take this view off the page.
                if isOnline, !wasOnline { Task { await run() } }
                wasOnline = isOnline
            }
        }
    }
}

/// The search button of the top bar.
struct SearchButton: View {
    @Environment(\.navigator) private var navigator
    var body: some View {
        RCIconButton(.search, label: "Search", kind: .ghost) { navigator.push(.search) }
            .accessibilityIdentifier("learn-search")
    }
}

/// A card that is one button.
struct LearnCardButton<Label: View>: View {
    private let isSelected: Bool
    private let action: @MainActor () -> Void
    private let label: Label

    init(isSelected: Bool = false, action: @escaping @MainActor () -> Void, @ViewBuilder label: () -> Label) {
        self.isSelected = isSelected
        self.action = action
        self.label = label()
    }

    var body: some View {
        Button(action: action) {
            label
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background(RCColor.surface, ignoresSafeAreaEdges: [])
                .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .buttonStyle(.rcCard)
    }
}

/// A legend's picture: the licensed portrait, else the initials on ink.
struct LegendPortrait: View {
    let name: String
    let url: String?
    var size: CGFloat = RCSize.avatarL

    var body: some View { RCAvatarView(name, url: url.flatMap(URL.init(string:)), size: size, look: .ink) }
}

/// A row that fills while the finger is on it.
struct LearnRowStyle: ButtonStyle {
    var isSelected = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed || isSelected ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
            .overlay(alignment: .leading) { if isSelected { RCColor.accent.frame(width: RCStroke.rule) } }
            .contentShape(.rect)
    }
}

/// The bar under a board that is stepped through: small buttons around the main one, 64 high. In very large text the main
/// button has a row of its own.
struct LearnTransport<Main: View, Leading: View, Trailing: View>: View {
    var showsGround = true
    @ViewBuilder let leading: Leading
    @ViewBuilder let main: Main
    @ViewBuilder let trailing: Trailing
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        Group {
            if textSize.isAccessibilitySize {
                VStack(spacing: RCSpacing.s8) {
                    main
                    HStack(spacing: RCSpacing.targetGap) {
                        leading
                        Spacer(minLength: 0)
                        trailing
                    }
                }
            } else {
                HStack(spacing: RCSpacing.targetGap) {
                    leading
                    main
                    trailing
                }
            }
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, RCSpacing.s8)
        .frame(minHeight: RCSize.reviewBar)
        .background { if showsGround { RCColor.surface.ignoresSafeArea(edges: .bottom) } }
        .overlay(alignment: .top) { if showsGround { RCRule() } }
        .toastsStayAbove()
    }
}

/// The page header on the left edge of a column that has the screen's margin already.
struct LearnHeader: View {
    let title: String
    let overline: String

    init(_ title: String, overline: String) {
        self.title = title
        self.overline = overline
    }

    var body: some View {
        RCPageHeader(title, overline: overline)
            .padding([.top, .horizontal], -RCSpacing.screenMargin)
            .padding(.bottom, -RCSpacing.s8)
    }
}
