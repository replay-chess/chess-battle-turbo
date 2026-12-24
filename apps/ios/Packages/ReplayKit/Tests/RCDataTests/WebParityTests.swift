import Foundation
import RCTestSupport
import Testing

@testable import RCData

/// The lists of the web and of this app are the same lists. When one of these fails, the web gained or lost a value.
@Suite("Same lists as the web")
struct WebParityTests {
    @Test func sessionSources() throws {
        let web = try RepoFiles.strings(ofConstant: "SOURCES", in: "apps/web/features/train/session-spec.ts")
        // "weakness" is only created by the drill sheet, never read from a link.
        #expect(Set(web).union(["weakness"]) == Set(SessionSource.allCases.map(\.rawValue)))
    }

    @Test func playHub() throws {
        let file = "apps/web/features/play/hub/hub-state.ts"
        #expect(try RepoFiles.strings(ofConstant: "HUB_TABS", in: file) == PlayTab.allCases.map(\.rawValue))
        #expect(try RepoFiles.strings(ofConstant: "HUB_COLORS", in: file) == ColorChoice.allCases.map(\.rawValue))
    }

    @Test func tournaments() throws {
        #expect(try RepoFiles.strings(ofConstant: "LIST_TABS", in: "apps/web/features/tournaments/derive.ts") == TournamentListTab.allCases.map(\.rawValue))
    }

    @Test func legendCompare() throws {
        let web = try RepoFiles.strings(ofConstant: "COMPARE_TABS", in: "apps/web/features/legend-compare/model.ts")
        #expect(Set(web) == Set(LegendCompareTab.allCases.map(\.rawValue)))
    }

    @Test func legendEntries() throws {
        #expect(try RepoFiles.strings(ofConstant: "LEGEND_ENTRIES", in: "packages/contracts/src/http/games.ts") == LegendEntry.allCases.map(\.rawValue))
    }

    @Test func gamesFilter() throws {
        let file = "packages/contracts/src/http/plain.ts"
        #expect(try RepoFiles.strings(ofConstant: "GAME_RESULT_FILTERS", in: file) == GamesFilter.Result.allCases.map(\.rawValue))
        #expect(try RepoFiles.strings(ofConstant: "GAME_TC_FILTERS", in: file) == GamesFilter.Speed.allCases.map(\.rawValue))
    }

    @Test func coachSources() throws {
        let web = try RepoFiles.strings(ofConstant: "CoachEntrySource", in: "apps/web/lib/coach/links.ts")
        #expect(Set(web) == Set(CoachLink.Source.allCases.map(\.rawValue)))
    }

    @Test("every code of the ledger has its status")
    func errorCodes() throws {
        let source = try RepoFiles.text("packages/contracts/src/http/codes.ts")
        let ledger = source.components(separatedBy: "ERROR_STATUS = {")[1].components(separatedBy: "} as const")[0]
        let codes = Set(ledger.matches(of: #/(?m)^\s{2}([a-z_]+): \d{3},/#).map { String($0.1) })
        let known: Set<String> = Set([
            APIErrorCode.invalidJSON, .validationFailed, .unauthorized, .subscriptionRequired, .paymentUpdateRequired, .forbidden,
            .reverificationRequired, .notFound, .conflict, .alreadySubscribed, .inFlight, .gone, .preconditionFailed, .payloadTooLarge,
            .idempotencyKeyReused, .illegalPosition, .illegalMoves, .clientUpgradeRequired, .rateLimited, .fairUseLimit, .internal,
            .upstreamUnavailable, .maintenance, .notConfigured, .unavailable,
        ].map(\.rawValue))
        #expect(codes == known)
    }
}
