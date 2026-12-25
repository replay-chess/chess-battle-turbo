import Foundation
import RCChess
import RCData
import RCTestSupport
import Testing

@testable import RCFeatureLearn

@Suite("Words of the Learn screens")
struct LearnTextTests {
    @Test("a search word starts a word of the name, without accents and capitals")
    func search() {
        #expect(LearnText.matches("Judit Polgár", "j pol"))
        #expect(LearnText.matches("José Raúl Capablanca", "raul"))
        #expect(LearnText.matches("Jean-Paul O’Kelly", "paul kel"))
        #expect(LearnText.matches("Mikhail Tal", "  "))
        #expect(!LearnText.matches("Mikhail Tal", "al"))
        #expect(!LearnText.matches("Mikhail Tal", "tal fischer"))
    }

    @Test(
        "what is sent for a search of the openings",
        arguments: [
            ("1. e4 e5 2.Nf3", "e4 e5 nf3"), ("1.e4 c5 2...Nc6", "e4 c5 nc6"), ("  Grünfeld   Defense ", "grunfeld defense"),
            ("C50", "c50"), ("1", "1"),
        ])
    func openingQuery(_ typed: String, _ sent: String) { #expect(LearnText.openingQuery(typed) == sent) }

    @Test("a search is never longer than the server takes")
    func longQuery() { #expect(LearnText.openingQuery(String(repeating: "e4 ", count: 60)).count <= 64) }

    @Test("counts", arguments: [(0, "0 positions"), (1, "1 position"), (3149, "3,149 positions")])
    func counts(_ n: Int, _ text: String) { #expect(LearnText.count(n, "position") == text) }

    @Test("themes", arguments: [("kingsideAttack", "Kingside attack"), ("sacrifice", "Sacrifice")])
    func themes(_ key: String, _ text: String) { #expect(LearnText.theme(key) == text) }

    @Test("clocks", arguments: [(60, 0, "1+0 Bullet"), (300, 3, "5+3 Blitz"), (600, 0, "10+0 Rapid"), (1800, 30, "30+30 Classical")])
    func clocks(_ initial: Int, _ increment: Int, _ text: String) {
        #expect(LearnText.clockTag(ClockSeconds(initialSeconds: initial, incrementSeconds: increment)) == text)
    }

    @Test("the ECO families are the web's")
    func families() throws {
        let web = try RepoFiles.text("apps/web/lib/catalog/eco.ts").replacing("'", with: "’")
        for family in EcoFamily.allCases {
            #expect(web.contains("\(family.letter): { name: \"\(family.name)\", description: \"\(family.description)\" }"))
        }
        #expect(EcoFamily(eco: "C50") == .c)
        #expect(EcoFamily("E") == .e)
        #expect(EcoFamily("x") == nil)
    }

    /// The page's text without its tags, entities and line breaks.
    private func plain(_ text: String) -> String {
        text.replacing("{\" \"}", with: " ").replacing(#/<[^>]*>/#, with: " ").replacing("&apos;", with: "’").replacing("'", with: "’")
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    @Test("the guide about openings says what the website says")
    func guide() throws {
        let page = plain(try RepoFiles.text("apps/web/app/(marketing)/(learn)/learn/openings/page.tsx"))
        #expect(OpeningsGuide.parts.map(\.id) == [1, 2, 3, 4])
        for part in OpeningsGuide.parts {
            #expect(page.contains(plain(part.title)))
            for block in part.blocks {
                switch block {
                case .heading(let text), .text(let text): #expect(page.contains(plain(text)))
                }
            }
        }
    }

    @Test("names and lines")
    func names() {
        #expect(LearnText.shortName("Garry Kasparov") == "Kasparov")
        #expect(LearnText.shortName("") == "")
        #expect(LearnText.line(["A", nil, " ", "B"]) == "A · B")
        #expect("King's Pawn Game".curly == "King’s Pawn Game")
        #expect("1858 · Paris".wrapped == "1858\u{A0}· Paris")
        #expect(LearnText.event("Paris Opera", 1858, round: nil) == "Paris Opera · 1858")
    }
}

@MainActor
@Suite("Who looks at a Learn screen")
struct VisitorTests {
    @Test(
        "each kind of person",
        arguments: [
            ("member-default", Visitor.member), ("signed-out", .out), ("non-member", .none), ("lapsed", .lapsed), ("trial", .member),
        ])
    func kinds(_ scenario: String, _ visitor: Visitor) async throws {
        let services = try await AppServices.loadedFixtures(scenario)
        #expect(Visitor(services.session) == visitor)
    }

    @Test("no button promises a price or a trial")
    func labels() {
        for visitor in [Visitor.out, .none, .lapsed, .member] {
            let label = visitor.label("Play vs Bot", to: "Play").lowercased()
            #expect(!label.contains("$") && !label.contains("trial") && !label.contains("free"))
        }
        #expect(Visitor.member.label("Play vs Bot", to: "Play") == "Play vs Bot")
        #expect(Visitor.out.label("Play vs Bot", to: "Play") == "Sign In to Play")
    }

    @Test("practice is not shown to a member without it, and meets everybody else")
    func practice() async throws {
        let services = try await AppServices.loadedFixtures("member-default")
        services.session.update { $0.flags["learn-v3"] = false }
        #expect(!LearnAccess(session: services.session).showsPractice)
        services.session.update { $0.flags["learn-v3"] = true }
        #expect(LearnAccess(session: services.session).showsPractice)
        #expect(LearnAccess(session: try await AppServices.loadedFixtures("signed-out").session).showsPractice)
    }
}
