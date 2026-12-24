import RCData
import RCDesign
import SwiftUI

/// `.help`: search, topics, answers, and the way to a person.
struct HelpScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var content: HelpContent?
    @State private var failed = false
    @State private var query = ""
    @State private var topic: String?
    @State private var open: String?

    var body: some View {
        SettingsPage(spacing: RCSpacing.s16) {
            Text(verbatim: "Help").rcTextStyle(RCType.title(screenHeight: RCScreen.height)).foregroundStyle(RCColor.text)
                .accessibilityAddTraits(.isHeader)
            if let content {
                RCSearchField("Search, e.g. “import games”", text: $query)
                if !isSearching {
                    ScrollView(.horizontal) {
                        HStack(spacing: RCSpacing.s8) {
                            ForEach(content.topics) { item in
                                RCChip(item.name, isOn: item.id == topic) {
                                    topic = item.id
                                    open = nil
                                }
                            }
                        }
                        .padding(.horizontal, RCSpacing.screenMargin)
                    }
                    .scrollIndicators(.hidden)
                    .padding(.horizontal, -RCSpacing.screenMargin)
                }
                answers(content)
                stillStuck
                if !isSearching { popular(content) }
            } else if failed {
                RCErrorState("Couldn't Load Help", message: "Check your connection and try again, or write to us.", style: .card) { await load() }
                stillStuck
            } else {
                RCSkeletonGroup { VStack(spacing: RCSpacing.s12) { ForEach(0..<7, id: \.self) { _ in RCSkeleton(height: 44) } } }
            }
        }
        .topBarTitle("Help")
        .task { await load() }
    }

    private var isSearching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    private func load() async {
        if content == nil, let copy = await services.api.cached(.help())?.value { show(copy) }
        do {
            show(try await services.api.value(.help()))
            failed = false
        } catch {
            if error.code != .cancelled { failed = content == nil }
        }
    }

    private func show(_ answer: HelpContent) {
        content = answer
        topic = topic ?? answer.topics.first?.id
    }

    // MARK: - Parts

    @ViewBuilder private func answers(_ content: HelpContent) -> some View {
        let found = isSearching ? HelpSearch.find(query, in: content.answers) : content.answers.filter { $0.topic == topic }
        if found.isEmpty {
            RCEmptyState("No Answers for “\(query.trimmingCharacters(in: .whitespaces))”", message: "Try other words, or ask us.", style: .card)
        } else {
            VStack(spacing: 0) {
                ForEach(found) { answer in
                    if answer.id != found.first?.id { RCRule(RCColor.borderSubtle) }
                    HelpAnswer(answer: answer, isOpen: open == answer.id) { open = open == answer.id ? nil : answer.id } follow: { navigator.open(path: $0) }
                }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
    }

    private var stillStuck: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            overline("Still stuck?")
            RCCard {
                VStack(alignment: .leading, spacing: RCSpacing.s12) {
                    Text(verbatim: "Write to us. We answer within one working day.").rcTextStyle(RCType.buttonSecondary)
                        .foregroundStyle(RCColor.textSoft)
                    RCButton("Contact Support", icon: .mail, kind: .secondary, fills: true) { navigator.push(.contact) }
                    SupportMailLink()
                }
            }
        }
    }

    @ViewBuilder private func popular(_ content: HelpContent) -> some View {
        if !content.popular.isEmpty {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                overline("Popular")
                ForEach(content.popular) { item in
                    RCCard(action: (item.title, { follow(item) })) {
                        VStack(alignment: .leading, spacing: RCSpacing.s4) {
                            overline(item.label)
                            Text(verbatim: item.title).rcTextStyle(RCType.navTitle).foregroundStyle(RCColor.text)
                            Text(verbatim: item.body).rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }

    private func follow(_ item: HelpContent.Popular) {
        let path = services.session.me == nil ? item.href : item.signedInHref ?? item.href
        // A part of this page.
        if path.hasPrefix("/help"), let part = path.split(separator: "#").dropFirst().first {
            topic = String(part)
            open = item.id
        } else {
            navigator.open(path: path)
        }
    }

    private func overline(_ text: String) -> some View {
        Text(verbatim: text).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
    }
}

enum HelpSearch {
    /// Answers with every word, those with the words in the question first.
    static func find(_ query: String, in answers: [HelpContent.Answer]) -> [HelpContent.Answer] {
        let words = query.split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return answers }
        func holds(_ text: String) -> Bool { words.allSatisfy { text.localizedStandardContains($0) } }
        let inQuestion = answers.filter { holds($0.q) }
        return inQuestion + answers.filter { answer in !holds(answer.q) && holds(answer.q + " " + answer.a) }
    }
}

private struct HelpAnswer: View {
    let answer: HelpContent.Answer
    let isOpen: Bool
    let toggle: @MainActor () -> Void
    let follow: @MainActor (String) -> Void
    @Environment(\.rcReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: toggle) {
                HStack(spacing: RCSpacing.s12) {
                    Text(verbatim: answer.q).rcTextStyle(RCType.button).foregroundStyle(RCColor.text).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    RCIcon.disclosure.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft).rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(.horizontal, RCSpacing.s12).padding(.vertical, RCSpacing.s12)
                .frame(minHeight: RCSize.rowSettings)
                .contentShape(.rect)
            }
            .buttonStyle(.rcCard)
            .accessibilityValue(isOpen ? "Open" : "Closed")
            if isOpen {
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    Text(verbatim: answer.a).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).textSelection(.enabled)
                    ForEach(answer.links, id: \.self) { link in RCButton(link.label, trailingIcon: .forward, kind: .text) { follow(link.href) } }
                }
                .padding(.horizontal, RCSpacing.s12).padding(.bottom, RCSpacing.s12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.opacity)
            }
        }
        .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: isOpen)
    }
}
