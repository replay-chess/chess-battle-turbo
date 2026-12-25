import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// A board between two players, the words under it and the buttons at the bottom: queue, challenge, shared position, legend
/// start. On a tablet on its side the words stand beside the board.
struct PlayStage<Top: View, Bottom: View, Details: View, Footer: View>: View {
    /// How the room is divided on a phone.
    enum BoardRoom {
        /// As large as it goes while the words keep a readable part.
        case large
        /// The words matter more: a part of the height.
        case part(CGFloat)
    }

    let board: BoardModel
    /// For VoiceOver.
    let label: String
    var room = BoardRoom.large
    var hasFooter = true
    @ViewBuilder let top: (_ isCompact: Bool) -> Top
    @ViewBuilder let bottom: (_ isCompact: Bool) -> Bottom
    @ViewBuilder let details: Details
    @ViewBuilder let footer: Footer
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        GeometryReader { place in
            let size = place.size
            if size.width >= 700, size.width > size.height {
                wide(size)
            } else if textSize.isAccessibilitySize {
                scrolling(size)
            } else {
                stacked(size)
            }
        }
        .background(RCColor.bg)
    }

    private func stacked(_ size: CGSize) -> some View {
        let isCompact = size.height < RCSize.compactStageHeight
        let bars = 2 * (isCompact ? RCSize.playerBarCompact : RCSize.playerBar)
        let width = min(size.width, Self.columnMax)
        return VStack(spacing: 0) {
            stage(side: side(width: width, height: size.height - bars), isCompact: isCompact).frame(maxWidth: width)
            RCRule()
            ScrollView {
                details
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .padding(.vertical, RCSpacing.s12)
                    .frame(maxWidth: width, alignment: .leading)
                    .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .background(RCColor.surface, ignoresSafeAreaEdges: hasFooter ? [] : .bottom)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .safeAreaInset(edge: .bottom, spacing: 0) { if hasFooter { ActionBar(ground: RCColor.surface) { footer } } }
    }

    private func side(width: CGFloat, height: CGFloat) -> CGFloat {
        switch room {
        case .large: max(min(width, height - Self.wordsMin), RCSize.minBoard)
        case .part(let part): max(min(width, height * part), RCSize.minBoard)
        }
    }

    /// Very large text needs the whole height: everything scrolls, the buttons stay.
    private func scrolling(_ size: CGSize) -> some View {
        let width = min(size.width, Self.columnMax)
        return ScrollView {
            VStack(spacing: 0) {
                stage(side: max(min(width, size.height * 0.36), RCSize.minBoard), isCompact: false)
                RCRule()
                details.padding(RCSpacing.screenMargin).frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: width)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if hasFooter { ActionBar { footer } } }
    }

    private func wide(_ size: CGSize) -> some View {
        let panel = min(max(size.width * 0.36, 320), 400)
        let isCompact = size.height < RCSize.compactStageHeight
        let bars = 2 * (isCompact ? RCSize.playerBarCompact : RCSize.playerBar)
        let gap = isCompact ? RCSpacing.s8 : RCSpacing.s16
        let side = max(min(size.width - panel - 3 * gap, size.height - bars - 2 * gap, RCSize.maxBoardPlay), 0)
        return HStack(spacing: gap) {
            stage(side: side, isCompact: isCompact).frame(width: side).frame(maxWidth: .infinity)
            VStack(spacing: 0) {
                ScrollView { details.padding(RCSpacing.cardPadding).frame(maxWidth: .infinity, alignment: .leading) }
                    .scrollBounceBehavior(.basedOnSize)
                if hasFooter { ActionBar(ground: RCColor.surface) { footer } }
            }
            .frame(width: panel)
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
        .padding(gap)
    }

    private func stage(side: CGFloat, isCompact: Bool) -> some View {
        VStack(spacing: 0) {
            top(isCompact).frame(maxWidth: max(side, Self.barMin))
            RCBoardPicture(board, look: .live, label: label).frame(width: side, height: side)
            bottom(isCompact).frame(maxWidth: max(side, Self.barMin))
        }
    }

    /// The bars are as wide as the board, unless it is too small for a name and a clock.
    private static var barMin: CGFloat { 312 }

    /// The least height of the words and the buttons under a large board.
    private static var wordsMin: CGFloat { 300 }
    private static var columnMax: CGFloat { 560 }
}

/// The words of a stage: a small heading, a serif title and a sentence.
struct StageHeading: View {
    let overline: String
    var color = RCColor.textSoft
    var icon: RCIcon?
    let title: String
    var message: String?

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            HStack(spacing: RCSpacing.s6) {
                if let icon { icon.scaled(size: RCSize.iconControl).foregroundStyle(color) }
                Overline(overline, color: color)
            }
            Text(verbatim: title).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            if let message {
                Text(verbatim: message).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The person on their own side of the board.
@MainActor
func ownPlayer(_ services: AppServices, pool: RatingPool? = nil, ratings: PlayHub.Ratings? = nil) -> RCPlayer {
    guard let user = services.session.me?.user else { return RCPlayer("You", look: .neutral) }
    let rating = pool.flatMap { pool in ratings.map { $0[pool] } }.flatMap { $0.known ? RatingText.text($0.rating, games: $0.games) : nil }
    return RCPlayer(user.name, rating: rating, avatar: user.avatarUrl.flatMap(URL.init(string:)), seed: user.ref, look: .neutral)
}

/// VoiceOver says a change that happens without a tap.
@MainActor
func announce(_ text: String) {
    guard !text.isEmpty else { return }
    AccessibilityNotification.Announcement(text).post()
}

/// The stage while its board is on its way.
struct StageSkeleton: View {
    enum Room { case large, part(CGFloat) }
    var room = Room.large

    var body: some View {
        RCSkeletonGroup {
            GeometryReader { place in
                let part: CGFloat = if case .part(let p) = room { p } else { 0.5 }
                let side = max(min(place.size.width, place.size.height * part, RCSize.maxBoardPlay), 0)
                VStack(spacing: RCSpacing.s12) {
                    VStack(spacing: 0) {
                        RCPlayerBarSkeleton()
                        RCSkeleton(width: side, height: side)
                        RCPlayerBarSkeleton()
                    }
                    .frame(width: side)
                    VStack(alignment: .leading, spacing: RCSpacing.s12) {
                        RCSkeleton(width: 160, height: RCSpacing.s12)
                        RCSkeleton(width: 240, height: RCSpacing.s24)
                        RCSkeleton(height: RCSize.touchTarget)
                    }
                    .padding(.horizontal, RCSpacing.screenMargin)
                    .frame(maxWidth: 560)
                }
                .frame(maxWidth: .infinity)
            }
        }
    }
}

/// A screen that did not load, with a way to try again.
struct LoadFailed: View {
    let error: APIError
    /// "The Challenge"
    let what: String
    let retry: @MainActor () async -> Void

    var body: some View {
        ScrollView {
            RCErrorState(
                error.isConnectivity ? "You’re Offline" : "\(what) Didn’t Load",
                message: error.isConnectivity ? "Check your connection and try again." : "Something went wrong on our side. Try again.",
                art: error.isConnectivity ? .offline : .error500, retry: retry)
        }
    }
}

/// "0:07", rounded down.
func elapsedText(_ milliseconds: Milliseconds) -> String { ClockText.countdown(milliseconds / 1000 * 1000) }
