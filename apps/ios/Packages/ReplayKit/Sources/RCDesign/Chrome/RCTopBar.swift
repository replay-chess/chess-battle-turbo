import SwiftUI

/// The 44 pt bar at the top of a screen (`05` §10 "Top bar"): the brand on a tab's first screen, back and a title above it.
public struct RCTopBar<Trailing: View>: View {
    public enum Leading {
        case brand(action: @MainActor () -> Void)
        case back(label: String, action: @MainActor () -> Void)
    }

    private let leading: Leading
    private let title: String?
    private let ground: Color
    private let trailing: Trailing

    /// `ground`: what the screen below has, `RCColor.surface` inside a sheet.
    public init(_ leading: Leading, title: String? = nil, ground: Color = RCColor.bg, @ViewBuilder trailing: () -> Trailing) {
        self.leading = leading
        self.title = title
        self.ground = ground
        self.trailing = trailing()
    }

    public var body: some View {
        TopBarLayout {
            switch leading {
            case .brand(let action): brand(action)
            case .back(let label, let action): back(label, action)
            }
            // Always one view for the layout, with or without a title.
            ZStack {
                if let title {
                    Text(title)
                        .rcTextStyle(RCType.navTitle)
                        .foregroundStyle(RCColor.text)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            HStack(spacing: 0) { trailing }
                // The 32 pt avatar inside its 44 pt target keeps its edge on the 16 pt margin.
                .padding(.trailing, -(RCSize.touchTarget - RCSize.avatarS) / 2)
        }
        .padding(.horizontal, RCSpacing.screenMargin)
        .frame(height: RCSize.topBar)
        .background { ground.ignoresSafeArea(edges: .top) }
    }

    private func brand(_ action: @escaping @MainActor () -> Void) -> some View {
        Button(action: action) {
            RCBrandLockup()
                .frame(minHeight: RCSize.touchTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("ReplayChess home")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("topbar-brand")
    }

    private func back(_ label: String, _ action: @escaping @MainActor () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: RCSpacing.s4) {
                RCIcon.back.view(size: RCSize.iconTab)
                Text(label).rcTextStyle(RCType.uiStrong, capped: true).lineLimit(1).truncationMode(.tail)
                    .frame(maxWidth: Self.backLabelMax, alignment: .leading)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .foregroundStyle(RCColor.text)
            .padding(.trailing, RCSpacing.s8)
            .frame(minWidth: RCSize.touchTarget, minHeight: RCSize.touchTarget, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label == "Back" ? label : "Back to \(label)")
        .accessibilityIdentifier("topbar-back")
    }

    private static var backLabelMax: CGFloat { 112 }
}

/// Leading at the left, trailing at the right, the title in the exact middle as long as it fits between them, else
/// pushed to the free side.
private struct TopBarLayout: Layout {
    private let gap: CGFloat = RCSpacing.s8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 320, height: RCSize.topBar))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        assert(subviews.count == 3, "leading, title and trailing, one view each")
        guard subviews.count == 3 else { return }
        let (leading, title, trailing) = (subviews[0], subviews[1], subviews[2])
        let left = leading.sizeThatFits(.unspecified).width
        let right = trailing.sizeThatFits(.unspecified).width
        leading.place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: .unspecified)
        trailing.place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: .unspecified)

        let free = max(0, bounds.width - left - right - 2 * gap)
        let width = min(title.sizeThatFits(.unspecified).width, free)
        let lowest = bounds.minX + left + gap
        let highest = max(lowest, bounds.maxX - right - gap - width)
        let x = min(max(bounds.midX - width / 2, lowest), highest)
        title.place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(width: width, height: bounds.height))
    }
}

/// The signed-in person's 32 pt picture in a 44 pt button: a photo, or initials in mono on a neutral ground (`05` §10.2).
public struct RCAccountButton: View {
    private let name: String?
    private let imageURL: URL?
    private let action: @MainActor () -> Void

    /// `name` nil = nobody is signed in: a person's outline.
    public init(name: String?, imageURL: URL? = nil, action: @escaping @MainActor () -> Void) {
        self.name = name
        self.imageURL = imageURL
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            RCAccountPicture(name: name, imageURL: imageURL)
                .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Account")
        .accessibilityValue(name ?? "Signed out")
        .accessibilityIdentifier("topbar-account")
    }
}

/// Initials as on the web: the first letter or digit of the first two words, "?" when there is none.
public func rcInitials(_ name: String) -> String {
    let letters = name.split(whereSeparator: \.isWhitespace).prefix(2)
        .compactMap { word in word.first { $0.isLetter || $0.isNumber } }
    return letters.isEmpty ? "?" : String(letters).uppercased()
}
