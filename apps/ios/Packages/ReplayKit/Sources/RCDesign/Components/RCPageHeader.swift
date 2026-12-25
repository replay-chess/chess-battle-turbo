import SwiftUI

/// The head of a screen (`05` §10 "PageHeader"): overline, serif title, an ⓘ in the line, actions at the right.
public struct RCPageHeader<Actions: View>: View {
    private let title: String
    private let overline: String?
    private let subtitle: String?
    private let info: String?
    private let actions: Actions

    /// `info`: what the ⓘ behind the title explains.
    public init(
        _ title: String, overline: String? = nil, subtitle: String? = nil, info: String? = nil,
        @ViewBuilder actions: () -> Actions = { EmptyView() }
    ) {
        self.title = title
        self.overline = overline
        self.subtitle = subtitle
        self.info = info
        self.actions = actions()
    }

    public var body: some View {
        RCActionLine(alignment: .bottom, rowSpacing: RCSpacing.s12) {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                if let overline { Text(verbatim: overline).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft) }
                HStack(spacing: RCSpacing.s8) {
                    Text(verbatim: title).rcTextStyle(titleStyle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    if let info { RCInfoButton(info, about: title) }
                }
                if let subtitle { Text(verbatim: subtitle).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } actions: {
            actions
        }
        .padding(RCSpacing.screenMargin)
    }

    private var titleStyle: RCTextStyle { RCType.title(screenHeight: RCScreen.height) }
}

/// The height of the screen, for the two type styles that follow it.
@MainActor
public enum RCScreen {
    #if os(iOS)
    public static let height: CGFloat = {
        let screen = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen }.first ?? UIScreen.main
        return max(screen.bounds.height, screen.bounds.width)
    }()
    #else
    public static let height: CGFloat = 852
    #endif
}

/// An ⓘ that explains the thing beside it: a small sheet on a phone, a popover on a tablet. Beside a word it takes the width
/// of its picture; the finger has 44.
public struct RCInfoButton: View {
    private let text: String
    private let subject: String
    @State private var isOpen = false
    @Environment(\.horizontalSizeClass) private var width

    public init(_ text: String, about subject: String) {
        self.text = text
        self.subject = subject
    }

    public var body: some View {
        let button = RCIconButton(.info, label: "About \(subject)", kind: .ghost, size: .small) { isOpen = true }
            .padding(.horizontal, -RCIconButton.reach)
        let words = Text(verbatim: text).rcTextStyle(RCType.body).foregroundStyle(RCColor.text)
        if width == .regular {
            button.popover(isPresented: $isOpen) {
                words.frame(width: Self.popoverWidth, alignment: .leading).padding(RCSpacing.s16)
                    .background(RCColor.surface, ignoresSafeAreaEdges: []).presentationBackground(RCColor.surface)
            }
        } else {
            button.rcSheet(isPresented: $isOpen, title: subject) { words.padding(.bottom, RCSpacing.s8) }
        }
    }

    private static let popoverWidth: CGFloat = 288
}

/// A title that opens and closes what is below it.
public struct RCDisclosure<Content: View>: View {
    private let title: String
    @Binding private var isOpen: Bool
    private let content: Content
    @Environment(\.rcReduceMotion) private var reduceMotion

    public init(_ title: String, isOpen: Binding<Bool>, @ViewBuilder content: () -> Content) {
        self.title = title
        _isOpen = isOpen
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(RCMotion.disclosure.animation(reduceMotion: reduceMotion)) { isOpen.toggle() }
            } label: {
                HStack(spacing: RCSpacing.s8) {
                    Text(verbatim: title).rcTextStyle(RCType.button).foregroundStyle(RCColor.text).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    RCIcon.disclosure.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft)
                        .rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .frame(minHeight: RCSize.touchTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(isOpen ? "Open" : "Closed")
            if isOpen { content.transition(.opacity) }
        }
    }
}
