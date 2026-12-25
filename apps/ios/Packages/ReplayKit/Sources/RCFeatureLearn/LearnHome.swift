import RCData
import RCDesign
import SwiftUI

/// The root of the Learn tab: a row of sections under the brand bar (docs/native/analysis/09 §5.0). A section keeps its
/// place and its search while another one shows.
struct LearnHome: View {
    enum Section: String, CaseIterable, Hashable {
        case legends, positions, openings, legendsGuide, openingsGuide

        var title: String {
            switch self {
            case .legends: "Legends"
            case .positions: "Positions"
            case .openings: "Openings"
            case .legendsGuide: "Guide: learning from legends"
            case .openingsGuide: "Guide: openings"
            }
        }
    }

    @Environment(\.screenActive) private var isActive
    @Environment(\.shellHasRail) private var hasRail
    @State private var section = Section.legends
    @State private var visited: Set<Section> = [.legends]

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                RCTabs(Section.allCases, selection: $section) { $0.title }
                // Beside the rail of a wide tablet there is no brand bar.
                if hasRail { SearchButton().padding(.trailing, RCSpacing.s8) }
            }
            .overlay(alignment: .bottom) { RCRule() }
            ZStack {
                ForEach(Section.allCases.filter(visited.contains), id: \.self) { item in
                    let isCurrent = item == section
                    page(item)
                        .environment(\.screenActive, isActive && isCurrent)
                        .opacity(isCurrent ? 1 : 0)
                        .allowsHitTesting(isCurrent)
                        .accessibilityHidden(!isCurrent)
                        .zIndex(isCurrent ? 1 : 0)
                }
            }
        }
        .onChange(of: section) { visited.insert(section) }
        .topBarTrailing { SearchButton() }
    }

    @ViewBuilder private func page(_ section: Section) -> some View {
        switch section {
        case .legends: LegendsSection { self.section = .positions }
        case .positions: PositionsSection { self.section = .legends }
        case .openings: OpeningsSection()
        case .legendsGuide: LegendsGuideSection { self.section = .legends }
        case .openingsGuide: OpeningsGuideSection { self.section = .openings }
        }
    }
}
