import SwiftUI

/// Nothing here yet, or it did not load (`05` §10 "EmptyState", §12).
public struct RCEmptyState: View {
    public enum Style: Sendable {
        /// A whole screen: dashed ghost rows, serif 36.
        case page
        /// Inside a card: serif 24.
        case card
    }

    public struct Action {
        let title: String
        let icon: RCIcon?
        let isLoading: Bool
        let run: @MainActor () -> Void
        public init(_ title: String, icon: RCIcon? = nil, isLoading: Bool = false, run: @escaping @MainActor () -> Void) {
            self.title = title
            self.icon = icon
            self.isLoading = isLoading
            self.run = run
        }
    }

    private let title: String?
    private let message: String
    private let icon: RCIcon?
    private let art: RCArt?
    private let style: Style
    private let primary: Action?
    private let link: Action?

    /// `art`: shown when the picture is in the app, else `icon`, else three ghost rows. The two error pictures are drawn when
    /// they are not in the app.
    public init(
        _ title: String?, message: String, icon: RCIcon? = nil, art: RCArt? = nil, style: Style = .page, primary: Action? = nil,
        link: Action? = nil
    ) {
        self.title = title
        self.message = message
        self.icon = icon
        self.art = art
        self.style = style
        self.primary = primary
        self.link = link
    }

    public var body: some View {
        VStack(spacing: style == .page ? RCSpacing.s24 : RCSpacing.s16) {
            picture
            VStack(spacing: RCSpacing.s8) {
                if let title {
                    Text(verbatim: title).rcTextStyle(style == .page ? RCType.emptyPage : RCType.cardSerif)
                        .foregroundStyle(RCColor.text)
                        .accessibilityAddTraits(.isHeader)
                }
                Text(verbatim: message).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            .multilineTextAlignment(.center)
            if primary != nil || link != nil {
                VStack(spacing: RCSpacing.s8) {
                    if let primary {
                        RCButton(primary.title, icon: primary.icon, size: .large, isLoading: primary.isLoading, action: primary.run)
                    }
                    if let link { RCButton(link.title, icon: link.icon, kind: .text, action: link.run) }
                }
            }
        }
        .frame(maxWidth: RCSize.readableMaxWidth)
        .padding(.horizontal, RCSpacing.screenMargin)
        .padding(.vertical, style == .page ? RCSpacing.s32 : RCSpacing.s20)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var picture: some View {
        if let art, art.isAvailable {
            let size = min(art.size, style == .page ? 160 : 96)
            art.image.resizable().scaledToFit().frame(width: size, height: size).accessibilityHidden(true)
        } else if art == .error404 || art == .error500 {
            RCFallenKing()
        } else {
            VStack(spacing: RCSpacing.s16) {
                if style == .page { RCGhostRows() }
                if let icon {
                    icon.view(size: RCSize.iconControlBar, weight: .light)
                        .foregroundStyle(RCColor.textSoft)
                        .frame(width: 40, height: 40)
                        .background(RCColor.fill, in: .circle)
                        .overlay { Circle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
                }
            }
        }
    }
}

/// The picture of the error pages: four squares, the white king standing, the black king lying on its side
/// (`apps/web/components/system/FallenKing.tsx`).
public struct RCFallenKing: View {
    private let size: CGFloat

    public init(size: CGFloat = 104) { self.size = size }

    public var body: some View {
        let square = size / 2
        VStack(spacing: 0) {
            ForEach(0..<2, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(0..<2, id: \.self) { column in
                        Self.square(isLight: (row + column).isMultiple(of: 2)).frame(width: square, height: square)
                            .overlay { king(row: row, column: column).frame(width: size * 0.4375, height: size * 0.4375) }
                    }
                }
            }
        }
        .background { Rectangle().fill(.white).shadow(color: .black.opacity(0.12), radius: 5, y: 2) }
        .accessibilityHidden(true)
    }

    @ViewBuilder private func king(row: Int, column: Int) -> some View {
        if row == 0, column == 0 {
            RCPiece.wK.image.shadow(color: .black.opacity(0.35), radius: 2, y: 2)
        } else if row == 1, column == 1 {
            RCPiece.bK.image.rotationEffect(.degrees(-78)).shadow(color: .black.opacity(0.35), radius: 2, y: 2)
        }
    }

    private static func square(isLight: Bool) -> Color {
        let grey = isLight ? 226.0 : 138.0
        return Color(red: grey / 255, green: grey / 255, blue: grey / 255)
    }
}

/// Three dashed rows that fade out: where a list would be.
struct RCGhostRows: View {
    var body: some View {
        VStack(spacing: RCSpacing.s8) {
            ForEach([RCOpacity.ghostRow1, RCOpacity.ghostRow2, RCOpacity.ghostRow3], id: \.self) { opacity in
                Rectangle()
                    .strokeBorder(RCColor.borderDashed, style: StrokeStyle(lineWidth: RCStroke.hairline, dash: [4, 4]))
                    .frame(height: RCSize.touchTarget)
                    .opacity(opacity)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Something did not load: an empty state whose button tries again and turns while it does.
public struct RCErrorState: View {
    private let title: String
    private let message: String
    private let style: RCEmptyState.Style
    private let art: RCArt?
    private let retry: (@MainActor () async -> Void)?
    @State private var isTrying = false

    public init(
        _ title: String, message: String, style: RCEmptyState.Style = .page, art: RCArt? = .error500,
        retry: (@MainActor () async -> Void)? = nil
    ) {
        self.title = title
        self.message = message
        self.style = style
        self.art = art
        self.retry = retry
    }

    public var body: some View {
        RCEmptyState(
            title, message: message, icon: art == .offline ? .offline : .statusWarn, art: art, style: style,
            primary: retry.map { retry in
                RCEmptyState.Action("Try Again", icon: .retry, isLoading: isTrying) {
                    isTrying = true
                    Task {
                        await retry()
                        isTrying = false
                    }
                }
            })
    }
}
