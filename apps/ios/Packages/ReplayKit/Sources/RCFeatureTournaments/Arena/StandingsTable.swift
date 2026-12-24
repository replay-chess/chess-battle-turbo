import RCData
import RCDesign
import SwiftUI

/// "#  PLAYER  GP  PTS": the head of the table and one row, for the running arena and for the results.
struct StandingsHead: View {
    var body: some View {
        StandingsColumns {
            Overline("#")
        } player: {
            Overline("Player")
        } games: {
            Overline("GP")
        } points: {
            Overline("Pts")
        }
        .frame(minHeight: RCSize.buttonSmall)
        .accessibilityHidden(true)
    }
}

struct StandingRowView: View {
    let row: StandingRow
    let isMe: Bool
    let open: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ row: StandingRow, isMe: Bool, open: @escaping @MainActor () -> Void) {
        self.row = row
        self.isMe = isMe
        self.open = open
    }

    var body: some View {
        Button(action: open) {
            StandingsColumns {
                Text(verbatim: "\(row.rank)").rcTextStyle(RCType.buttonSecondary).monospacedDigit().foregroundStyle(RCColor.textSoft)
                    .contentTransition(.numericText())
            } player: {
                HStack(spacing: RCSpacing.s12) {
                    if !textSize.isAccessibilitySize { PersonAvatar(person: row.player, size: RCSize.avatarXS) }
                    Text(verbatim: isMe ? "\(row.player.displayName) (you)" : row.player.displayName)
                        .rcTextStyle(isMe ? RCType.button : RCType.buttonSecondary).foregroundStyle(RCColor.text)
                        .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                    if row.fire { RCTag("2×", tone: .warn) }
                }
            } games: {
                Text(verbatim: "\(row.games)").rcTextStyle(RCType.buttonSecondary).monospacedDigit().foregroundStyle(RCColor.textSoft)
            } points: {
                Text(verbatim: "\(row.score)").rcTextStyle(RCType.button).monospacedDigit().foregroundStyle(RCColor.text)
                    .contentTransition(.numericText())
            }
            .frame(minHeight: Self.height)
            .background(isMe ? RCColor.fill : RCColor.surface, ignoresSafeAreaEdges: [])
            .contentShape(.rect)
        }
        .buttonStyle(.rcCard)
        .disabled(row.player.username == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityHint(row.player.username == nil ? "" : "Opens the profile")
    }

    private var label: String {
        let name = isMe ? "You, \(row.player.displayName)" : row.player.displayName
        return "\(ArenaCopy.ordinal(row.rank)), \(name), \(row.score) \(row.score == 1 ? "point" : "points"), \(ArenaCopy.games(row.games))"
            + (row.fire ? ". \(ArenaCopy.fire)" : "")
    }

    static let height: CGFloat = 48
}

/// The columns grow with the text, so "12" never breaks.
private struct StandingsColumns<Rank: View, Player: View, Games: View, Points: View>: View {
    @ViewBuilder let rank: Rank
    @ViewBuilder let player: Player
    @ViewBuilder let games: Games
    @ViewBuilder let points: Points
    @ScaledMetric(relativeTo: .body) private var narrow: CGFloat = 32
    @ScaledMetric(relativeTo: .body) private var wide: CGFloat = 40

    var body: some View {
        HStack(spacing: RCSpacing.s8) {
            rank.frame(width: narrow, alignment: .leading)
            player.frame(maxWidth: .infinity, alignment: .leading)
            games.frame(width: narrow, alignment: .trailing)
            points.frame(width: wide, alignment: .trailing)
        }
        .lineLimit(1)
        .padding(.horizontal, RCSpacing.cardPaddingCompact)
    }
}
