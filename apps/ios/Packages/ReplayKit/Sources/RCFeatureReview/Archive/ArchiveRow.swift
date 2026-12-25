import RCData
import RCDesign
import SwiftUI

/// One game: result, opponent and note, date, rating change.
struct ArchiveRow: View {
    let row: GameRow
    @Environment(\.dynamicTypeSize) private var typeSize

    static let minHeight: CGFloat = 60
    static let tagWidth: CGFloat = 48
    private static let deltaWidth: CGFloat = 30

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: RCSpacing.s6) {
                    tag
                    who
                    HStack(spacing: RCSpacing.s12) {
                        date
                        delta
                    }
                }
            } else {
                HStack(spacing: RCSpacing.sheetGap) {
                    tag.frame(minWidth: Self.tagWidth, alignment: .leading)
                    who
                    date
                    delta.frame(minWidth: Self.deltaWidth, alignment: .trailing)
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: Self.minHeight, alignment: .leading)
        .padding(.vertical, typeSize.isAccessibilitySize ? RCSpacing.s12 : 0)
        .padding(.horizontal, RCSpacing.s12)
        .contentShape(.rect)
    }

    private var tag: some View {
        let result = ArchiveText.result(row.result)
        return RCTag(result.title, tone: result.tone)
    }

    private var who: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s2) {
            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
                Text(verbatim: row.opponent.name).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).truncationMode(.tail)
                if let rating = ArchiveText.rating(row.opponent) {
                    Text(verbatim: rating).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft).layoutPriority(1)
                }
            }
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            let note = ArchiveText.note(row)
            HStack(spacing: RCSpacing.s6) {
                if note.isBusy { RCSpinner(size: RCSize.iconTag) }
                if typeSize.isAccessibilitySize {
                    Text(verbatim: note.text).rcTextStyle(RCType.ui)
                } else {
                    // Without room for all of it the move number goes, not the end of a word.
                    ViewThatFits(in: .horizontal) {
                        Text(verbatim: note.text)
                        Text(verbatim: note.text.components(separatedBy: " · ").dropLast().joined(separator: " · "))
                        Text(verbatim: note.text)
                    }
                    .rcTextStyle(RCType.ui)
                    .lineLimit(1)
                }
            }
            .foregroundStyle(RCColor.textSoft)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var date: some View {
        Text(verbatim: row.playedAtLabel).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft).lineLimit(1).fixedSize()
    }

    private var delta: some View {
        let value = row.ratingDelta ?? 0
        return Text(verbatim: ArchiveText.delta(row.ratingDelta)).rcTextStyle(RCType.rating)
            .foregroundStyle(value > 0 ? RCColor.good : value < 0 ? RCColor.bad : RCColor.textSoft)
            .lineLimit(1).fixedSize()
    }
}

struct ArchiveRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? RCColor.fill : .clear, ignoresSafeAreaEdges: [])
            .rcAnimation(RCMotion.press, value: configuration.isPressed)
    }
}
