import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// A small heading in capitals above a choice.
struct Overline: View {
    private let text: String
    private let color: Color
    init(_ text: String, color: Color = RCColor.textSoft) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A choice with its heading. VoiceOver reads the heading as the name of the group.
struct LabelledChoice<Content: View>: View {
    let label: String
    @ViewBuilder let content: Content

    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s6) {
            Overline(label).accessibilityAddTraits(.isHeader)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

/// A segmented control; with very large text, chips in rows, because four words do not fit beside each other then.
struct ChoiceBar<Option: Hashable>: View {
    let options: [Option]
    @Binding var selection: Option
    let title: (Option) -> String
    @Environment(\.dynamicTypeSize) private var textSize

    init(_ options: [Option], selection: Binding<Option>, title: @escaping (Option) -> String) {
        self.options = options
        _selection = selection
        self.title = title
    }

    var body: some View {
        if textSize.isAccessibilitySize {
            RCChipGroup(options, selection: $selection, title: title)
        } else {
            RCSegmented(options, selection: $selection, title: title)
        }
    }
}

/// Buttons beside each other; below each other when the text is very large.
struct ButtonRow<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let layout = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: RCSpacing.s8)) : AnyLayout(HStackLayout(spacing: RCSpacing.s8))
        layout { content }
    }
}

/// The bar with the main button at the bottom of a screen, above the tab bar or the home indicator.
struct ActionBar<Content: View>: View {
    var ground = RCColor.bg
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: RCSpacing.s8) { content }
            .frame(maxWidth: RCSize.readableMaxWidth)
            .padding(.horizontal, RCSpacing.screenMargin)
            .padding(.vertical, RCSpacing.s8)
            .frame(maxWidth: .infinity)
            .background { ground.ignoresSafeArea(edges: .bottom) }
            .overlay(alignment: .top) { RCRule() }
    }
}

/// "Time  Blitz 5+3 · rated": names on the left in one column, values on the right.
struct FactRows: View {
    struct Fact: Hashable {
        var name: String
        var value: String
        /// Mono 12 after the value: a rating.
        var detail: String?
    }

    let facts: [Fact]
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        if textSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                ForEach(facts, id: \.self) { fact in
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Overline(fact.name)
                        value(fact)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } else {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: RCSpacing.s16, verticalSpacing: RCSpacing.s8) {
                ForEach(facts, id: \.self) { fact in
                    GridRow {
                        Overline(fact.name)
                        value(fact)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func value(_ fact: Fact) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s6) {
            Text(verbatim: fact.value).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
            if let detail = fact.detail {
                Text(verbatim: detail).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// The paywall card in place of a member's part (ARCHITECTURE R12).
struct MemberCard: View {
    let reason: PaywallReason
    /// "A membership lets you …"
    let purpose: String
    let action: @MainActor () -> Void

    var body: some View {
        RCCard {
            VStack(alignment: .leading, spacing: RCSpacing.s12) {
                Text(verbatim: MemberText.title(reason)).rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: MemberText.message(reason, to: purpose)).rcTextStyle(RCType.buttonSecondary)
                    .foregroundStyle(RCColor.textSoft)
                RCButton(MemberText.button(reason), size: .large, fills: true, action: action)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("member-card")
    }
}
