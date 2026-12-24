import RCData
import RCDesign
import SwiftUI

/// The filters of My Games. The button says how many games they leave.
struct ArchiveFilterSheet: View {
    let total: (GamesFilter) async -> Int?
    let onApply: @MainActor (GamesFilter) -> Void
    @State private var filter: GamesFilter
    @State private var count: Int?

    init(filter: GamesFilter, total: @escaping (GamesFilter) async -> Int?, onApply: @escaping @MainActor (GamesFilter) -> Void) {
        self.total = total
        self.onApply = onApply
        _filter = State(initialValue: filter)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s20) {
            section("Result") {
                RCChipGroup([nil] + GamesFilter.Result.allCases.map(Optional.some), selection: result) { result in
                    result.map(ArchiveText.result) ?? "All"
                }
            }
            section("Time control") {
                RCFlow {
                    ForEach(GamesFilter.Speed.allCases, id: \.self) { speed in
                        RCChip(ArchiveText.speed(speed), isOn: filter.speeds.contains(speed)) { filter.speeds.formSymmetricDifference([speed]) }
                    }
                }
            }
            RCCheckbox("Only games with moments to review", isOn: $filter.momentsOnly)
            if filter.tournament != nil {
                RCChip(GamesFilter.Chip.tournament.title, isOn: true, isRemovable: true) { filter.tournament = nil }
            }
            VStack(spacing: RCSpacing.s4) {
                RCButton(ArchiveText.showButton(count), size: .large, fills: true) { onApply(filter) }
                if !filter.chips.isEmpty { RCButton("Clear All", kind: .text) { filter.clearChips() } }
            }
            .frame(maxWidth: .infinity)
        }
        .task(id: filter) {
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            let next = await total(filter)
            if !Task.isCancelled { count = next }
        }
    }

    /// One of them, or all.
    private var result: Binding<GamesFilter.Result?> {
        Binding(get: { filter.results.count == 1 ? filter.results.first : nil }, set: { filter.results = $0.map { [$0] } ?? [] })
    }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: title).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).accessibilityAddTraits(.isHeader)
            content()
        }
    }
}
