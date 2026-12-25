#if os(macOS)
import AppKit
import RCChess
import RCDesign
import SwiftUI
import Testing

@testable import RCData
@testable import RCFeatureTrain

/// Pictures of the states that no fixture has: `RC_PICTURES=<folder> scripts/test.sh --mac PictureTests`.
@MainActor
@Suite("Pictures", .enabled(if: ProcessInfo.processInfo.environment["RC_PICTURES"] != nil))
struct PictureTests {
    private func shoot(_ name: String, height: CGFloat = 640, _ services: AppServices, @ViewBuilder _ view: () -> some View) async throws {
        RCFonts.register()
        let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["RC_PICTURES"]))
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let content = view()
        for scheme in [ColorScheme.light, .dark] {
            let host = NSHostingView(
                rootView: content.frame(width: 393, height: height, alignment: .top).background(RCColor.bg)
                    .environment(\.services, services).environment(\.colorScheme, scheme))
            host.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 393, height: height), styleMask: .borderless, backing: .buffered, defer: false)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(300))
            let picture = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: picture)
            try picture.representation(using: .png, properties: [:])?.write(to: folder.appending(path: "\(name)-\(scheme == .dark ? "dark" : "light").png"))
        }
    }

    @Test func weakness() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        let model = WeaknessModel(services)
        var profile = try await services.api.value(.weakness())
        profile.status = .computing
        profile.games.inScope = 64
        profile.progress = .init(
            pct: 46, etaSec: 640, stalled: true, orphaned: false, analysed: 9, target: 50,
            steps: [
                .init(key: .import, label: "Import your games", pct: 100, state: .done), .init(key: .grade, label: "Grade every move", pct: 46, state: .run),
                .init(key: .patterns, label: "Find the patterns", pct: 0, state: .wait), .init(key: .compare, label: "Compare with players of your rating", pct: 0, state: .wait),
            ])
        try await shoot("weakness-computing", services) { ComputingView(profile: profile).padding(16) }
        profile.status = .ready
        try await shoot("weakness-just-ready", height: 300, services) { JustReadyView(profile: profile) {}.padding(16) }
        profile.status = .failed
        profile.failure = .init(code: "compute_failed", retryable: true)
        try await shoot("weakness-failed", services) { FailedView(profile: profile, model: model).padding(16) }
        profile.failure = .init(code: "paused", retryable: false)
        try await shoot("weakness-paused", services) { FailedView(profile: profile, model: model).padding(16) }
        profile.status = .insufficient
        profile.games = .init(analysed: 12, inScope: 13, pending: 1, required: 20, preliminaryFrom: 5)
        profile.offers.includeBullet = .init(bulletGames: 8)
        profile.preliminary = [
            .init(pattern: "pin", label: "Missed pins", seenIn: 3, of: 12), .init(pattern: "threat", label: "Missed threats", seenIn: 5, of: 12),
        ]
        try await shoot("weakness-preliminary", height: 860, services) { InsufficientView(profile: profile, model: model).padding(16) }
    }

    @Test func others() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        var page = try await services.api.value(.bank())
        page.state = .caughtUp
        page.counts.due = 0
        page.counts.cap = 10
        page.counts.capRemaining = 0
        try await shoot("bank-caught-up", services) { BankCaughtUp(page: page) {} }
        try await shoot("runner-done", height: 360, services) {
            DoneBlock(
                text: "Session done · 9 of 10 graded. Next reviews are scheduled.", isSaving: true, note: "No more puzzles right now.", isEnding: false,
                summary: {}, again: {}
            ).padding(16)
        }
        var session = try await services.api.value(.session("cm76xmk8132a3dt002xld38bs"))
        session.kind = .openings
        session.items = Array(session.items.prefix(2))
        for i in session.items.indices {
            session.items[i].kind = .openingLine
            session.items[i].sourceLabel = "Your opening lines · C50"
            session.items[i].opening = OpeningDrill(
                slug: "italian", eco: "C50", name: "Italian Game", startFen: FEN.initial, userColor: .white,
                plies: OpeningPlies(san: [], uci: ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"], fens: []), ideas: [nil, nil, nil, nil, nil],
                intro: "The bishop aims at f7, the weakest point of Black’s camp.")
        }
        let opening = session
        try await shoot("opening-line", height: 790, services) { OpeningsView(model: OpeningsModel(opening, services)) }
    }
}
#endif
