import NukeUI
import SwiftUI

/// A player's picture (`05` §10.2): the image, else initials in the serif on one of six gradients.
public struct RCAvatarView: View {
    public enum Look: Sendable {
        case person
        /// The signed-in person's small picture, engines.
        case neutral
        /// "You", legends without a licensed portrait.
        case ink
    }

    private let name: String
    private let seed: String
    private let url: URL?
    private let size: CGFloat
    private let look: Look

    /// `seed`: the player's reference id, so the colour is the same as on the web; nil takes the name. Sizes:
    /// `RCSize.avatarXS` to `avatarXL`.
    public init(_ name: String, seed: String? = nil, url: URL? = nil, size: CGFloat = RCSize.avatarS, look: Look = .person) {
        self.name = name
        self.seed = seed ?? name
        self.url = url
        self.size = size
        self.look = look
    }

    public var body: some View {
        ZStack {
            initials
            if let url {
                LazyImage(url: url) { state in
                    if let image = state.image { image.resizable().scaledToFill() }
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(.circle)
        .overlay { Circle().strokeBorder(look == .neutral ? RCColor.borderStrong : RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement()
        .accessibilityLabel(name)
        .accessibilityAddTraits(.isImage)
    }

    @ViewBuilder private var initials: some View {
        let text = Text(verbatim: rcInitials(name))
        switch look {
        case .person:
            RCAvatar.gradient(seed: seed)
                .overlay {
                    text.font(RCType.wordmark.fixedFont(size: RCAvatar.initialsSize(avatar: size)))
                        .foregroundStyle(Self.white)
                        .shadow(color: Self.shade, radius: 0.5, x: 0, y: 1)
                }
        case .neutral:
            RCColor.fill.overlay { text.font(RCType.overline.fixedFont(size: mono)).foregroundStyle(RCColor.textSoft) }
        case .ink:
            RCColor.accent.overlay { text.font(RCType.overline.fixedFont(size: mono)).foregroundStyle(RCColor.onAccent) }
        }
    }

    private var mono: CGFloat { max(RCType.overline.size, size * 0.34) }
    /// On the gradients in both themes.
    private static let white = RCColorValue(0xFFFFFF).color
    private static let shade = RCColorValue(0x000000, 0.18).color
}
