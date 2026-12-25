import SwiftUI

/// How tall a sheet is.
public enum RCSheetHeight: Hashable, Sendable {
    /// As its content, at most 90 % of the screen.
    case fit
    /// 60 %: move list, long menus.
    case medium
    /// 90 %.
    case large

    fileprivate var share: CGFloat? {
        switch self {
        case .fit: nil
        case .medium: 0.6
        case .large: 0.9
        }
    }
}

extension View {
    /// The bottom sheet of the design (`05` §10 "Sheet"): square, attached to three edges, with a grabber, an overline title
    /// and an X. The system's partial sheet floats beside the edges on current iOS and has round corners, so this one is our
    /// own. It covers everything, also the tab bar, and closes by the X, the scrim, a drag down or VoiceOver's escape.
    ///
    /// Use it for menus, choices and short tasks. A whole screen above another one is a route of the navigator. To open one
    /// from here, close the sheet and navigate in `onClosed`: only one thing at a time can be presented.
    ///
    /// `isClosable` false: only the buttons inside end it. No X, and the scrim and a drag do nothing.
    public func rcSheet<Content: View>(
        isPresented: Binding<Bool>, title: String? = nil, height: RCSheetHeight = .fit, isClosable: Bool = true,
        onClosed: @escaping @MainActor () -> Void = {}, @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        modifier(
            RCOverlayPresenter(isPresented: isPresented, onClosed: onClosed) { close in
                RCSheetPanel(title: title, height: height, isClosable: isClosable, close: close, content: content)
            })
    }

    /// The same for a thing that is shown: nil closes it.
    public func rcSheet<Item, Content: View>(
        item: Binding<Item?>, title: String? = nil, height: RCSheetHeight = .fit, onClosed: @escaping @MainActor () -> Void = {},
        @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        modifier(
            RCItemPresenter(item: item, onClosed: onClosed) { shown, close in
                RCSheetPanel(title: title, height: height, close: close) { content(shown) }
            })
    }

    /// The same with a title for each thing.
    public func rcSheet<Item, Content: View>(
        item: Binding<Item?>, title: @escaping (Item) -> String?, height: RCSheetHeight = .fit,
        onClosed: @escaping @MainActor () -> Void = {}, @ViewBuilder content: @escaping (Item) -> Content
    ) -> some View {
        modifier(
            RCItemPresenter(item: item, onClosed: onClosed) { shown, close in
                RCSheetPanel(title: title(shown), height: height, close: close) { content(shown) }
            })
    }

    /// A question in the middle of the screen (`05` §10 "Dialog"), for things that cannot be undone. Cancel comes first and
    /// is what VoiceOver reads first after the text. `onConfirm` runs when the dialog has left the screen.
    public func rcDialog(
        isPresented: Binding<Bool>, title: String, message: String, confirm: String, isDanger: Bool = true, cancel: String = "Cancel",
        onConfirm: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(
            RCDialogPresenter(
                isPresented: isPresented, title: title, message: message, confirm: confirm, isDanger: isDanger, cancel: cancel,
                onConfirm: onConfirm))
    }
}

private struct RCDialogPresenter: ViewModifier {
    @Binding var isPresented: Bool
    let title, message, confirm: String
    let isDanger: Bool
    let cancel: String
    let onConfirm: @MainActor () -> Void
    @State private var isConfirmed = false

    func body(content: Content) -> some View {
        content.modifier(
            RCOverlayPresenter(isPresented: $isPresented) {
                guard isConfirmed else { return }
                isConfirmed = false
                onConfirm()
            } panel: { close in
                RCDialogPanel(
                    title: title, message: message, confirm: confirm, isDanger: isDanger, cancel: cancel, close: close
                ) {
                    isConfirmed = true
                    close()
                }
            })
    }
}

/// Shows something above everything else without the system's own look and movement.
struct RCOverlayPresenter<Panel: View>: ViewModifier {
    @Binding var isPresented: Bool
    var onClosed: @MainActor () -> Void = {}
    @ViewBuilder let panel: (_ close: @escaping @MainActor () -> Void) -> Panel
    @State private var isCovering = false

    func body(content: Content) -> some View {
        content
            .modifier(RCCover(isCovering: $isCovering, onClosed: onClosed) {
                panel { isPresented = false }
                    .environment(\.rcOverlayIsOpen, isPresented)
                    .environment(\.rcOverlayDidClose, RCOverlayDidClose { if !isPresented { cover(false) } })
            })
            .onChange(of: isPresented, initial: true) { if isPresented { cover(true) } }
    }

    private func cover(_ on: Bool) {
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) { isCovering = on }
    }
}

private struct RCItemPresenter<Item, Panel: View>: ViewModifier {
    @Binding var item: Item?
    let onClosed: @MainActor () -> Void
    @ViewBuilder let panel: (_ item: Item, _ close: @escaping @MainActor () -> Void) -> Panel
    /// Kept while the panel leaves.
    @State private var shown: Item?

    func body(content: Content) -> some View {
        content
            .modifier(
                RCOverlayPresenter(isPresented: Binding(get: { item != nil }, set: { if !$0 { item = nil } }), onClosed: onClosed) { close in
                    if let shown = item ?? shown { panel(shown, close) }
                }
            )
            .onChange(of: item == nil, initial: true) { if let item { shown = item } }
    }
}

private struct RCCover<Panel: View>: ViewModifier {
    @Binding var isCovering: Bool
    let onClosed: @MainActor () -> Void
    @ViewBuilder let panel: () -> Panel

    func body(content: Content) -> some View {
        #if os(iOS)
        content.fullScreenCover(isPresented: $isCovering, onDismiss: onClosed) { panel().presentationBackground(.clear) }
        #else
        content.sheet(isPresented: $isCovering, onDismiss: onClosed) { panel() }
        #endif
    }
}

struct RCOverlayDidClose: Sendable {
    let run: @MainActor @Sendable () -> Void
}

private struct OverlayIsOpenKey: EnvironmentKey { static let defaultValue = true }
private struct OverlayDidCloseKey: EnvironmentKey { static let defaultValue = RCOverlayDidClose {} }

extension EnvironmentValues {
    /// False once the panel must leave.
    var rcOverlayIsOpen: Bool {
        get { self[OverlayIsOpenKey.self] }
        set { self[OverlayIsOpenKey.self] = newValue }
    }
    /// To be called when it has left.
    var rcOverlayDidClose: RCOverlayDidClose {
        get { self[OverlayDidCloseKey.self] }
        set { self[OverlayDidCloseKey.self] = newValue }
    }
}

/// Runs the way in and out of a panel: `progress` is 0 outside and 1 in place.
private struct RCPanelMotion: ViewModifier {
    let token: RCMotionToken
    @Binding var isIn: Bool
    @Environment(\.rcOverlayIsOpen) private var isOpen
    @Environment(\.rcOverlayDidClose) private var didClose
    @Environment(\.rcReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .onAppear { withAnimation(token.animation(reduceMotion: reduceMotion)) { isIn = true } }
            .onChange(of: isOpen) {
                guard !isOpen else { return }
                withAnimation(token.animation(reduceMotion: reduceMotion) ?? .linear(duration: 0)) { isIn = false } completion: { didClose.run() }
            }
    }
}

struct RCSheetPanel<Content: View>: View {
    let title: String?
    let height: RCSheetHeight
    var isClosable = true
    let close: @MainActor () -> Void
    @ViewBuilder let content: () -> Content

    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var isIn = false
    @State private var contentHeight: CGFloat = 0
    @State private var headerHeight: CGFloat = 0
    @State private var pull: CGFloat = 0

    /// A sheet on a tablet does not become a wide band.
    private static var maxWidth: CGFloat { 560 }
    private static var maxShare: CGFloat { 0.9 }

    var body: some View {
        GeometryReader { proxy in
            let full = proxy.size.height + proxy.safeAreaInsets.top + proxy.safeAreaInsets.bottom
            let limit = full * (height.share ?? Self.maxShare) - proxy.safeAreaInsets.bottom - headerHeight
            ZStack(alignment: .bottom) {
                RCColor.scrim.ignoresSafeArea()
                    .opacity(isIn ? 1 : 0)
                    .onTapGesture { if isClosable { close() } }
                    .accessibilityHidden(true)
                panel(bodyHeight: height == .fit ? min(contentHeight, limit) : limit, scrolls: contentHeight > limit + 0.5)
                    .frame(maxWidth: Self.maxWidth)
                    .offset(y: reduceMotion ? 0 : isIn ? pull : full)
                    .opacity(reduceMotion && !isIn ? 0 : 1)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .modifier(RCPanelMotion(token: RCMotion.sheet, isIn: $isIn))
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { if isClosable { close() } }
    }

    private func panel(bodyHeight: CGFloat, scrolls: Bool) -> some View {
        VStack(spacing: 0) {
            header
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerHeight = $0 }
                .contentShape(.rect)
                .gesture(drag, including: isClosable ? .all : .subviews)
            ScrollView {
                VStack(alignment: .leading, spacing: RCSpacing.sheetGap) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, RCSpacing.sheetPadding)
                    .padding(.top, RCSpacing.s8)
                    .padding(.bottom, RCSpacing.s12)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDisabled(!scrolls && height == .fit)
            // The words can end exactly at the edge: the bar at the side says that there is more.
            .scrollIndicatorsFlash(trigger: scrolls)
            .frame(height: max(0, bodyHeight))
        }
        .background { RCColor.surface.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { RCRule(RCColor.borderStrong) }
    }

    private var header: some View {
        VStack(spacing: 0) {
            Capsule().fill(RCColor.borderStrong).frame(width: RCSize.grabberWidth, height: RCSize.grabberHeight)
                .padding(.top, RCSpacing.s8)
                .opacity(isClosable ? 1 : 0)
                .accessibilityHidden(true)
            HStack(spacing: RCSpacing.s8) {
                if let title {
                    Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                        .accessibilityAddTraits(.isHeader)
                }
                Spacer(minLength: 0)
                if isClosable { RCIconButton(.close, label: "Close", kind: .ghost, size: .small, action: close) }
            }
            .padding(.leading, RCSpacing.sheetPadding)
            .padding(.trailing, RCSpacing.sheetPadding - RCIconButton.reach)
        }
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .global)
            .onChanged { pull = max(0, $0.translation.height) }
            .onEnded { end in
                if end.translation.height > 80 || end.predictedEndTranslation.height > 240 {
                    close()
                } else {
                    withAnimation(RCMotion.sheet.animation(reduceMotion: reduceMotion)) { pull = 0 }
                }
            }
    }
}

struct RCDialogPanel: View {
    let title: String
    let message: String
    let confirm: String
    let isDanger: Bool
    let cancel: String
    let close: @MainActor () -> Void
    let onConfirm: @MainActor () -> Void

    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var isIn = false

    var body: some View {
        ZStack {
            RCColor.scrimModal.ignoresSafeArea().opacity(isIn ? 1 : 0).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                // Words that are taller than the screen scroll; the buttons stay.
                ViewThatFits(in: .vertical) {
                    words
                    ScrollView { words }
                }
                RCRule()
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: RCSpacing.sheetGap) {
                        Spacer(minLength: 0)
                        buttons(fill: false)
                    }
                    VStack(spacing: RCSpacing.sheetGap) { buttons(fill: true) }
                }
                .padding(.horizontal, RCSpacing.dialogPadding)
                .padding(.vertical, RCSpacing.cardPaddingCompact)
            }
            .frame(maxWidth: RCSize.dialogMaxWidth, alignment: .leading)
            .background { RCColor.surface.rcShadow(.dialog) }
            .overlay { Rectangle().strokeBorder(RCColor.borderStrong, lineWidth: RCStroke.hairline) }
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s8)
            .scaleEffect(isIn || reduceMotion ? 1 : RCMotion.pop.fromScale)
            .opacity(isIn ? 1 : 0)
        }
        .modifier(RCPanelMotion(token: RCMotion.pop, isIn: $isIn))
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: title).rcTextStyle(RCType.heading(screenHeight: 0)).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: message).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(RCSpacing.dialogPadding)
    }

    @ViewBuilder private func buttons(fill: Bool) -> some View {
        RCButton(cancel, kind: .secondary, fills: fill, action: close)
        RCButton(confirm, kind: isDanger ? .danger : .primary, fills: fill, action: onConfirm)
    }
}

/// A row of a menu in a sheet, 44 high: an icon, a title, a check when it is the current one.
public struct RCMenuRow: View {
    private let title: String
    private let icon: RCIcon?
    private let note: String?
    private let isOn: Bool
    private let isDanger: Bool
    private let action: @MainActor () -> Void
    @Environment(\.isEnabled) private var isEnabled

    public init(
        _ title: String, icon: RCIcon? = nil, note: String? = nil, isOn: Bool = false, isDanger: Bool = false,
        action: @escaping @MainActor () -> Void
    ) {
        self.title = title
        self.icon = icon
        self.note = note
        self.isOn = isOn
        self.isDanger = isDanger
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s12) {
                if let icon { icon.scaled(size: RCSize.iconControlBar) }
                VStack(alignment: .leading, spacing: RCSpacing.s2) {
                    Text(verbatim: title).rcTextStyle(RCType.body)
                    if let note { Text(verbatim: note).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if isOn { RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.accent) }
            }
            .foregroundStyle(!isEnabled ? RCColor.textDisabled : isDanger ? RCColor.bad : RCColor.text)
            .padding(.horizontal, RCSpacing.sheetPadding)
            .padding(.vertical, RCSpacing.s8)
            .frame(minHeight: note == nil ? RCSize.menuItem : RCSize.rowSettings)
        }
        .buttonStyle(RCRowStyle())
        // In a sheet the row reaches its edges.
        .padding(.horizontal, -RCSpacing.sheetPadding)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
