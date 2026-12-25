import RCData
import RCDesign
import SwiftUI

/// `.legal(_)`: the terms, the privacy policy, the cookie policy and the licences as native text (ARCHITECTURE R28). The
/// words come from the server, so a change reaches every version of the app; the last copy stays on the device.
struct LegalScreen: View {
    let page: LegalPage

    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var document: LegalDocument?
    @State private var failed = false
    @State private var showsContents = false
    @State private var showsDeletion = false
    /// A link of the sheet, followed when the sheet has left.
    @State private var next: URL?

    var body: some View {
        ScrollViewReader { reader in
            SettingsPage(spacing: RCSpacing.s24) {
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    Text(verbatim: document?.title ?? page.title).rcTextStyle(RCType.title(screenHeight: RCScreen.height))
                        .foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                    if let dates { Text(verbatim: dates).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft) }
                }
                if let document {
                    if document.sections.count > 3 { contents(document, reader) }
                    ForEach(Array(document.sections.enumerated()), id: \.element.id) { index, section in
                        LegalSectionView(number: index + 1, section: section).id(section.id)
                    }
                } else if failed {
                    RCErrorState("Couldn't Load This Page", message: "Check your connection and try again.", style: .card) { await load() }
                } else {
                    RCSkeletonGroup {
                        VStack(alignment: .leading, spacing: RCSpacing.s12) { ForEach(0..<9, id: \.self) { _ in RCSkeleton(height: 16) } }
                    }
                }
                if page == .licenses { SoftwareLicences() }
                SupportMailLink(subject: document?.title ?? page.title)
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            follow(url)
            return .handled
        })
        .tint(RCColor.text)
        .rcSheet(isPresented: $showsDeletion, title: "Your account", height: .large, onClosed: { if let next { follow(next) } }) {
            DeletionText()
                .environment(\.openURL, OpenURLAction { url in
                    next = url
                    showsDeletion = false
                    return .handled
                })
                .tint(RCColor.text)
        }
        .topBarTitle(page.title)
        .task { await load() }
    }

    private var dates: String? {
        guard let document else { return nil }
        let parts = [document.updated.map { "Last updated \(LegalDate.words($0))" }, document.effective.map { "effective \(LegalDate.words($0))" }]
        let text = parts.compactMap { $0 }.joined(separator: " · ")
        return text.isEmpty ? nil : text
    }

    private func load() async {
        let request = APIRequest.legal(LegalText(page))
        if document == nil { document = await services.api.cached(request)?.value }
        do {
            document = try await services.api.value(request)
            failed = false
        } catch {
            if error.code != .cancelled { failed = document == nil }
        }
    }

    private func contents(_ document: LegalDocument, _ reader: ScrollViewProxy) -> some View {
        RCDisclosure("Contents", isOpen: $showsContents) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(document.sections.enumerated()), id: \.element.id) { index, section in
                    Button {
                        withAnimation { reader.scrollTo(section.id, anchor: .top) }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s12) {
                            Text(verbatim: "\(index + 1).").rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                            Text(verbatim: section.title).rcTextStyle(RCType.buttonSecondary).foregroundStyle(RCColor.text)
                                .multilineTextAlignment(.leading)
                        }
                        .frame(maxWidth: .infinity, minHeight: RCSize.touchTarget, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    /// Our own paths stay inside the app.
    private func follow(_ url: URL) {
        next = nil
        guard url.scheme == nil || url.scheme == LegalRuns.pathScheme else { return navigator.openSystemURL(url) }
        // Who is signed in deletes the account in Settings; everybody else reads how it is done.
        guard url.path() == "/delete-account" else { return navigator.open(path: url.path()) }
        if services.session.me == nil { showsDeletion = true } else { navigator.push(.settings(.account)) }
    }
}

/// How an account is deleted by who cannot sign in: the same words as the page on our site.
private struct DeletionText: View {
    @Environment(\.services) private var services
    @State private var document: LegalDocument?
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s24) {
            if let document {
                Text(verbatim: document.title).rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
                ForEach(Array(document.sections.enumerated()), id: \.element.id) { index, section in
                    LegalSectionView(number: index + 1, section: section)
                }
            } else if failed {
                RCErrorState("Couldn't Load This Page", message: "Check your connection and try again.", style: .card) { await load() }
            } else {
                RCSkeletonGroup { VStack(alignment: .leading, spacing: RCSpacing.s12) { ForEach(0..<9, id: \.self) { _ in RCSkeleton(height: 16) } } }
            }
        }
        .task { await load() }
    }

    private func load() async {
        let request = APIRequest.legal(.deleteAccount)
        document = await services.api.cached(request)?.value ?? document
        do {
            document = try await services.api.value(request)
        } catch {
            if error.code != .cancelled { failed = document == nil }
        }
    }
}

enum LegalDate {
    /// "2026-12-01" → "1 December 2026"
    static func words(_ day: String) -> String {
        guard let date = try? Date(day, strategy: .iso8601.year().month().day()) else { return day }
        return date.formatted(Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: .gmt).day().month(.wide).year())
    }
}

enum LegalRuns {
    /// A path has no scheme, and `Text` opens only whole addresses.
    static let pathScheme = "rcpath"

    static func text(_ runs: [LegalDocument.Run]) -> AttributedString {
        runs.reduce(into: AttributedString()) { all, run in
            var part = AttributedString(run.text)
            if let href = run.href, let url = href.hasPrefix("/") ? URL(string: "\(pathScheme):\(href)") : URL(string: href) {
                part.link = url
                part.underlineStyle = .single
            }
            all += part
        }
    }
}

private struct LegalSectionView: View {
    let number: Int
    let section: LegalDocument.Section

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s12) {
            Text(verbatim: "\(number). \(section.title)").rcTextStyle(RCType.rowTitle).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            ForEach(Array(section.blocks.enumerated()), id: \.offset) { _, block in
                switch block {
                case .paragraph(let runs): words(runs)
                case .list(let items):
                    VStack(alignment: .leading, spacing: RCSpacing.s8) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .firstTextBaseline, spacing: RCSpacing.s8) {
                                Text(verbatim: "•").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft).accessibilityHidden(true)
                                words(item)
                            }
                        }
                    }
                case .table(let caption, let head, let rows): LegalTable(caption: caption, head: head, rows: rows)
                }
            }
        }
    }

    private func words(_ runs: [LegalDocument.Run]) -> some View {
        Text(LegalRuns.text(runs)).rcTextStyle(RCType.body).foregroundStyle(RCColor.text).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A phone is too narrow for columns: every row is a small list of "heading: value".
private struct LegalTable: View {
    let caption: String
    let head: [String]
    let rows: [[[LegalDocument.Run]]]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: caption).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft).padding(RCSpacing.s12)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                RCRule(RCColor.borderSubtle)
                VStack(alignment: .leading, spacing: RCSpacing.s8) {
                    ForEach(Array(row.enumerated()), id: \.offset) { column, cell in
                        VStack(alignment: .leading, spacing: 0) {
                            if column > 0, head.indices.contains(column) {
                                Text(verbatim: head[column]).rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
                            }
                            Text(LegalRuns.text(cell)).rcTextStyle(column == 0 ? RCType.button : RCType.buttonSecondary)
                                .foregroundStyle(RCColor.text)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(RCSpacing.s12)
            }
        }
        .background(RCColor.surface, ignoresSafeAreaEdges: [])
        .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        .accessibilityElement(children: .contain)
    }
}

/// Everything that other people wrote and this build contains, with the text of its licence. It is in the app itself, so
/// it is there without a connection.
private struct SoftwareLicences: View {
    @State private var open: String?

    var body: some View {
        VStack(alignment: .leading, spacing: RCSpacing.s8) {
            Text(verbatim: "In This App").rcTextStyle(RCType.sectionSerif).foregroundStyle(RCColor.text).accessibilityAddTraits(.isHeader)
            VStack(spacing: 0) {
                ForEach(LicenceTexts.all) { item in
                    if item.id != LicenceTexts.all.first?.id { RCRule(RCColor.borderSubtle) }
                    row(item)
                }
            }
            .background(RCColor.surface, ignoresSafeAreaEdges: [])
            .overlay { Rectangle().strokeBorder(RCColor.border, lineWidth: RCStroke.hairline) }
        }
    }

    private func row(_ item: LicenceTexts.Item) -> some View {
        let isOpen = open == item.id
        return VStack(alignment: .leading, spacing: 0) {
            Button { open = isOpen ? nil : item.id } label: {
                HStack(spacing: RCSpacing.s12) {
                    VStack(alignment: .leading, spacing: RCSpacing.s2) {
                        Text(verbatim: item.name).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                        Text(verbatim: "\(item.what) · \(item.licence)").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    RCIcon.disclosure.scaled(size: RCSize.iconControl).foregroundStyle(RCColor.textSoft).rotationEffect(.degrees(isOpen ? 180 : 0))
                }
                .padding(RCSpacing.s12)
                .contentShape(.rect)
            }
            .buttonStyle(.rcCard)
            .accessibilityValue(isOpen ? "Open" : "Closed")
            if isOpen {
                Text(verbatim: item.text).rcTextStyle(RCType.axis).foregroundStyle(RCColor.text).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, RCSpacing.s12).padding(.bottom, RCSpacing.s12)
            }
        }
    }
}
