import RCBoard
import RCData
import RCDesign
import SwiftUI

struct MilestonesPanel: View {
    let model: ProfileModel

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            switch model.milestones {
            case .loading: ProfileRowsSkeleton()
            case .failed: PartError { await model.loadMilestones() }
            case .loaded(let all):
                if all.achieved.isEmpty {
                    Text(verbatim: model.isOwn ? "Your first milestones appear after your first reviewed game." : "No milestones yet.")
                        .rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.textSoft)
                }
                ForEach(all.achieved) { MilestoneRow(item: $0) }
                if !all.next.isEmpty {
                    Text(verbatim: "Next").rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).padding(.top, RCSpacing.s12)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(all.next) { MilestoneRow(item: $0) }
                }
            }
        }
        .task { await model.loadMilestones() }
    }
}

/// A reached milestone with its date, or a goal with how far it is.
struct MilestoneRow: View {
    let item: MilestoneItem
    @Environment(\.navigator) private var navigator
    @Environment(\.services) private var services

    var body: some View {
        // A link to the page that is open leads nowhere.
        if let href = item.href, href != "/profile", services.session.me != nil {
            Button { navigator.open(path: href) } label: { card(isLink: true) }.buttonStyle(.rcCard)
        } else {
            card(isLink: false)
        }
    }

    private var isReached: Bool { item.achievedAt != nil }

    private func card(isLink: Bool) -> some View {
        HStack(spacing: RCSpacing.s12) {
            picture.frame(width: 56, height: 56).opacity(isReached ? 1 : RCOpacity.milestoneLocked).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: RCSpacing.s2) {
                Text(verbatim: item.achievedAt.map(ProfileText.day) ?? "\(item.progress) / \(item.target)").rcTextStyle(RCType.overline)
                    .foregroundStyle(RCColor.textSoft)
                Text(verbatim: item.title).rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text)
                if let detail = item.detail { Text(verbatim: detail).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft) }
                if !isReached {
                    RCProgressBar(Double(item.progress) / Double(max(1, item.target)), label: "\(item.progress) of \(item.target)")
                        .padding(.top, RCSpacing.s4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if isLink { RCIcon.forward.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft).accessibilityHidden(true) }
        }
        .padding(RCSpacing.s12)
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(isReached ? RCColor.border : RCColor.borderSubtle, lineWidth: RCStroke.hairline) }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var picture: some View {
        if let fen = item.fen {
            RCMiniBoard(fen: fen, size: 56)
        } else if let art = isReached ? item.art : .milestoneLocked, art.isAvailable {
            art.image.resizable().scaledToFit()
        } else {
            Rectangle().fill(RCColor.fill).overlay { RCIcon.star.scaled(size: RCSize.iconTab).foregroundStyle(RCColor.text) }
        }
    }
}
