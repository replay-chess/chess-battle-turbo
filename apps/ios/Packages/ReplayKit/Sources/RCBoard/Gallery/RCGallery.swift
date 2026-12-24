#if DEBUG
import RCDesign
import SwiftUI

/// Every component and state of the design on a few pages, for a look in the simulator:
///
///     scripts/screenshot.sh --route /dev/gallery/controls --out controls.png --dark
///     scripts/screenshot.sh --route /dev/gallery/fields/search --out search.png      (scrolls to a section)
///
/// Not in Staging or Release builds.
public struct RCGallery: View {
    public enum Page: String, CaseIterable, Identifiable {
        case type, colors, icons, controls, choices, fields, rows, feedback, empty, overlays, data, plan, board, boards, game, furniture, zones,
            result, speed
        public var id: String { rawValue }
    }

    /// Where a link leads: "/dev/gallery", "/dev/gallery/controls", "/dev/gallery/controls/danger".
    public struct Target: Equatable {
        public var page: Page?
        public var section: String?

        public init?(route: String) {
            let parts = route.split(separator: "/").map(String.init)
            guard parts.starts(with: ["dev", "gallery"]) else { return nil }
            page = parts.dropFirst(2).first.flatMap(Page.init(rawValue:))
            section = parts.dropFirst(3).first
        }
    }

    private let target: Target
    public init(_ target: Target) { self.target = target }

    public var body: some View {
        if let page = target.page {
            GalleryPage(page: page, section: target.section)
        } else {
            NavigationStack {
                ScrollView {
                    RCRowGroup("Gallery") {
                        ForEach(Page.allCases) { page in
                            NavigationLink {
                                GalleryPage(page: page, section: nil)
                            } label: {
                                RCRow(page.rawValue.capitalized) {} trailing: { RCRowArrow() }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(RCSpacing.s16)
                }
                .background(RCColor.bg)
            }
        }
    }
}

private struct GalleryPage: View {
    let page: RCGallery.Page
    let section: String?

    var body: some View {
        Group {
            switch page {
            case .board: GalleryLiveBoard()
            case .game: GalleryGame(variant: section ?? "")
            case .result: GalleryResult(variant: section ?? "")
            case .speed: GallerySpeed()
            default:
                ScrollViewReader { scroll in
                    ScrollView {
                        VStack(alignment: .leading, spacing: RCSpacing.s24) { sections }
                            .padding(.vertical, RCSpacing.s16)
                    }
                    .onAppear { if let section { scroll.scrollTo(section, anchor: .top) } }
                }
            }
        }
        .background { RCColor.bg.ignoresSafeArea() }
    }

    @ViewBuilder private var sections: some View {
        switch page {
        case .type: GalleryType()
        case .colors: GalleryColors()
        case .icons: GalleryIcons()
        case .controls: GalleryControls()
        case .choices: GalleryChoices()
        case .fields: GalleryFields()
        case .rows: GalleryRows()
        case .feedback: GalleryFeedback()
        case .empty: GalleryEmpty()
        case .overlays: GalleryOverlays(opens: section)
        case .data: GalleryData()
        case .plan: GalleryPlan()
        case .boards: GalleryBoards()
        case .furniture: GalleryFurniture()
        case .zones: GalleryZones()
        case .board, .game, .result, .speed: EmptyView()
        }
    }
}

/// A part of a page with its name; the name in lower case is the link's last part.
struct GallerySection<Content: View>: View {
    let title: String
    var isWide = false
    @ViewBuilder let content: () -> Content

    init(_ title: String, isWide: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.title = title
        self.isWide = isWide
        self.content = content
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                .padding(.horizontal, isWide ? RCSpacing.s16 : 0)
            content()
        }
        .padding(.horizontal, isWide ? 0 : RCSpacing.s16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .id(title.lowercased().replacingOccurrences(of: " ", with: "-"))
    }
}
#endif
