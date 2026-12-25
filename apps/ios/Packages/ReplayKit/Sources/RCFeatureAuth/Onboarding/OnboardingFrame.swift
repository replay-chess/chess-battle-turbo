import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The bar above every step: back, where one is, and the way out.
struct OnboardingHeader: View {
    let model: OnboardingModel
    @State private var asksToSignOut = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                ViewThatFits(in: .horizontal) {
                    // "Step 1 of 4 · Accounts", or only the first half.
                    Text(verbatim: model.shown.label).lineLimit(1)
                    Text(verbatim: String(model.shown.label.prefix { $0 != "·" }).trimmingCharacters(in: .whitespaces)).lineLimit(1).minimumScaleFactor(0.7)
                }
                .rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                .accessibilityLabel(model.shown.label)
                .padding(.horizontal, Self.side)
                HStack {
                    if model.previous != nil {
                        RCIconButton(.back, label: "Back", kind: .ghost) { model.back() }
                            .disabled(model.isBusy)
                            .padding(.leading, -RCSpacing.s12)
                            .accessibilityIdentifier("onboarding-back")
                    }
                    Spacer(minLength: 0)
                    RCButton("Sign Out", kind: .text, size: .small) { asksToSignOut = true }
                        .padding(.trailing, -RCSpacing.s4)
                        .accessibilityIdentifier("onboarding-signout")
                }
            }
            .frame(height: RCSize.topBar)
            RCStepProgress(step: model.shown.part, of: 4).frame(maxWidth: RCSize.readableMaxWidth)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, RCSpacing.screenMargin)
        .background { RCColor.bg.ignoresSafeArea(edges: .top) }
        .rcDialog(
            isPresented: $asksToSignOut, title: "Sign Out?", message: "What you’ve chosen so far is kept. Sign in again to go on from here.",
            confirm: "Sign Out", cancel: "Stay") { Task { await model.signOut() } }
    }

    /// The label stands in the middle of the screen, so both sides keep the width of the longer one.
    private static let side: CGFloat = 84
}

/// The position below the words of a step.
struct StepBoard {
    var model: BoardModel
    /// "Your first legend position"
    var title: String
    /// What VoiceOver says instead of the picture.
    var label: String

    /// Kasparov against Topalov, Wijk aan Zee 1999: the first position that somebody plays here.
    static func legend(_ title: String) -> Self {
        Self(
            model: BoardModel(fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24"), title: title,
            label: "Kasparov vs Topalov 1999, after 23…Qd6. White to move.")
    }
}

/// One step: its words, a board where there is room for one, and its buttons below.
struct OnboardingPage<Content: View, Footer: View>: View {
    var board: StepBoard?
    /// In the place of the board where there is no room for one.
    var art: RCArt?
    /// False while there is no button: no empty bar then.
    var hasFooter = true
    @ViewBuilder let content: () -> Content
    @ViewBuilder let footer: () -> Footer
    @State private var room: CGFloat = 0
    @State private var used: CGFloat = 0
    @State private var width: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                VStack(alignment: .leading, spacing: RCSpacing.s16) { content() }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGSize.self) { $0.size } action: {
                        used = $0.height
                        width = $0.width
                    }
                if let board, let side = boardSide {
                    VStack(spacing: RCSpacing.sheetGap) {
                        RCBoardPicture(board.model, label: board.label).frame(width: side, height: side)
                        Text(verbatim: board.title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                } else if let art, let side = artSide(art) {
                    art.image.resizable().scaledToFit().frame(width: side, height: side).frame(maxWidth: .infinity).accessibilityHidden(true)
                }
            }
            .frame(maxWidth: RCSize.readableMaxWidth)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.top, RCSpacing.s20)
            .padding(.bottom, RCSpacing.s16)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        #endif
        // Without the bar below, which is a safe area.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0 }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if hasFooter {
                VStack(spacing: RCSpacing.s8) { footer() }
                    .frame(maxWidth: RCSize.readableMaxWidth)
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.top, RCSpacing.sheetGap)
                    .padding(.bottom, RCSpacing.s8)
                    .frame(maxWidth: .infinity)
                    .background { RCColor.bg.ignoresSafeArea(edges: .bottom) }
                    .overlay(alignment: .top) { RCRule() }
            }
        }
    }

    /// As wide as the text, or what is left of the screen's height. Below 220 points a board says nothing.
    private var boardSide: CGFloat? {
        guard room > 0, used > 0 else { return nil }
        let left = room - used - Self.around
        return left < Self.leastBoard ? nil : min(width, left)
    }

    private func artSide(_ art: RCArt) -> CGFloat? {
        guard room > 0, used > 0, art.isAvailable else { return nil }
        let left = room - used - RCSpacing.s20 - RCSpacing.s16 * 2
        return left < 96 ? nil : min(art.size, left)
    }

    /// A picture may be smaller than a board to play on.
    private static var leastBoard: CGFloat { 220 }
    /// The margins of the page and the line below the board.
    private static var around: CGFloat { RCSpacing.s20 + RCSpacing.s16 * 2 + RCSpacing.sheetGap + 20 }
}

/// The head of a step: a serif title and what it is about.
struct StepTitle: View {
    let title: String
    let lead: String?
    /// Beside the words, on a page that is too long for a picture of its own.
    let art: RCArt?
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ title: String, _ lead: String? = nil, art: RCArt? = nil) {
        self.title = title
        self.lead = lead
        self.art = art
    }

    var body: some View {
        HStack(alignment: .top, spacing: RCSpacing.s12) {
            words.frame(maxWidth: .infinity, alignment: .leading)
            if let art, art.isAvailable, !textSize.isAccessibilitySize {
                art.image.resizable().scaledToFit().frame(width: 88, height: 88).accessibilityHidden(true)
            }
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: title).rcTextStyle(RCType.onboardingTitle).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("onboarding-title")
            if let lead { Text(verbatim: lead).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft) }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A mono heading inside a step.
struct StepLabel: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
    }
}

/// A sentence with an icon below the control it belongs to.
struct StepNote: View {
    enum Kind { case bad, good, wait, plain }
    let text: Text
    let kind: Kind

    init(_ text: Text, _ kind: Kind = .bad) {
        self.text = text
        self.kind = kind
    }

    init(_ text: String, _ kind: Kind = .bad) { self.init(Text(verbatim: text), kind) }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
            icon.alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
            text.rcTextStyle(RCType.ui).foregroundStyle(kind == .bad ? RCColor.bad : RCColor.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(kind == .good ? RCSpacing.sheetGap : 0)
        .background(kind == .good ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var icon: some View {
        switch kind {
        case .bad: RCIcon.statusWarn.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.bad)
        case .good: RCIcon.selected.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.text)
        case .wait: RCSpinner(size: RCSize.iconControl)
        case .plain: RCIcon.info.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft)
        }
    }
}

/// A sentence in a box of its own, with an icon.
struct StepBox: View {
    let icon: RCIcon
    let text: Text

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.sheetGap) {
            icon.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.text).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
            text.rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(RCSpacing.s12)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .combine)
    }
}
