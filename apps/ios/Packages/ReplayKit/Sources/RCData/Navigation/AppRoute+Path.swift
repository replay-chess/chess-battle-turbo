import Foundation

extension AppRoute {
    /// The web path of this route, nil for routes that exist only in the app. `LinkRouter` reads it back to an equal
    /// route, so it also serves as the stored form of a route.
    public var webPath: String? {
        switch self {
        case .home: "/home"

        case .play(let l):
            LinkBuilder("play")
                .adding("tab", l.tab?.rawValue).adding("position", l.position).adding("opening", l.opening)
                .adding("tc", l.timeControl?.rawValue).adding("color", l.color?.rawValue)
                .adding("strength", l.strength?.rawValue).adding("from", l.friendStart?.rawValue)
                .adding("rated", flag: l.friendRated).adding("pos", l.onlinePosition?.rawValue)
                .adding("opponent", l.opponent).string
        case .queue(let l):
            LinkBuilder("play", "online")
                .adding("tc", l.timeControl.rawValue).adding("pos", l.position.rawValue).adding("color", l.color.rawValue).string
        case .challenge(let code): LinkBuilder("play", "friend", code).string
        case .join(let code): LinkBuilder("join", code).string
        case .legendStart(let slug, let entry, let color):
            LinkBuilder("play", "legend", slug)
                .adding("entry", entry?.rawValue)
                .adding("color", color == .white ? "w" : color == .black ? "b" : nil).string
        case .sharedReview(let code): LinkBuilder("r", code.lowercased()).string
        case .sharedPosition(let code): LinkBuilder("s", code.lowercased()).string

        case .game(let ref): LinkBuilder("game", ref).string

        case .tournaments(let tab, let selected): LinkBuilder("tournaments").adding("tab", tab?.rawValue).adding("t", selected).string
        case .tournament(let slug, let view, let code): LinkBuilder("t", slug).adding("view", view?.rawValue).adding("c", code).string
        case .tournamentJoin(let slug, let code, let inviter): LinkBuilder("t", slug, "join").adding("c", code).adding("i", inviter).string
        case .tournamentInvite(let code, let inviter): LinkBuilder("join-tournament", code).adding("i", inviter).string
        case .tournamentResults(let slug): LinkBuilder("t", slug, "results").string

        case .train: "/train"
        case .mistakeBank(let l):
            LinkBuilder("train", "bank")
                .adding("view", l.view?.rawValue).adding("theme", l.theme).adding("phase", l.phase?.rawValue)
                .adding("source", l.source?.rawValue).string
        case .trainSession(let l): l.webPath
        case .trainSummary(let ref, let graded): LinkBuilder("train", "session", ref, "summary").adding("n", graded).string
        case .weaknessProfile: "/train/weakness"
        case .weaknessDrill(let pattern): LinkBuilder("train", "weakness", pattern).string

        case .legends: "/legends"
        case .legend(let slug): LinkBuilder("legends", slug).string
        case .legendPositions: "/legends/positions"
        case .legendPosition(let slug): LinkBuilder("legends", "positions", slug).string
        case .legendsGuide: "/learn/legends"
        case .openings: "/openings"
        case .openingsFamily(let letter): LinkBuilder("openings", "eco", letter).string
        case .opening(let slug): LinkBuilder("openings", slug).string
        case .openingsGuide: "/learn/openings"
        case .openingDrill(let slug): LinkBuilder("learn", "openings", "drill", slug).string
        case .lesson(let slug, let from): LinkBuilder("learn", "lessons", slug).adding("from", from?.rawValue).string
        case .lessonComplete(let slug): LinkBuilder("learn", "lessons", slug, "complete").string
        case .search: nil

        case .games(let f):
            LinkBuilder("games")
                .adding("q", f.search)
                .adding("result", GamesFilter.Result.allCases.filter(f.results.contains).map(\.rawValue).joined(separator: ","))
                .adding("tc", GamesFilter.Speed.allCases.filter(f.speeds.contains).map(\.rawValue).joined(separator: ","))
                .adding("moments", if: f.momentsOnly).adding("source", f.source?.rawValue).adding("tournament", f.tournament).string
        case .review(let l):
            LinkBuilder("review", l.ref)
                .adding("from", l.from?.rawValue).adding("tab", l.tab?.rawValue).adding("ply", l.ply)
                .adding("m", l.moment.map { $0 + 1 }).string
        case .reviewComplete(let ref): LinkBuilder("review", ref, "complete").string
        case .reviewShare(let ref): LinkBuilder("review", ref, "share").string
        case .legendCompare(let ref, let tab, let ply):
            LinkBuilder("review", ref, "legend").adding("tab", tab?.rawValue).adding("ply", ply).string
        case .practice(let start):
            switch start {
            case .game(let ref, let ply): LinkBuilder("practice").adding("game", ref).adding("ply", ply).string
            case .position(let ref): LinkBuilder("practice").adding("position", ref).string
            case .fen(let fen): LinkBuilder("practice").adding("fen", fen).string
            }

        case .coach(let l):
            (l.gameRef.map { LinkBuilder("review", $0, "coach") } ?? LinkBuilder("coach"))
                .adding("ply", l.gameRef == nil ? nil : l.ply).adding("explain", if: l.explain && l.gameRef != nil)
                .adding("q", l.question).adding("from", l.from?.rawValue).string

        case .profile(let tab): LinkBuilder("profile").adding("tab", tab?.rawValue).string
        case .player(let username, let tab): LinkBuilder("@" + username).adding("tab", tab?.rawValue).string
        case .playerRef(let ref): LinkBuilder("profile", ref).string
        case .profileEdit: "/profile/edit"

        case .settings(let section): section.map { LinkBuilder("settings", $0.rawValue).string } ?? "/settings"
        case .membership: "/settings/membership"
        case .help: "/help"
        case .contact: "/contact"
        case .howWeGrade: "/how-we-grade"
        case .legal(let page): LinkBuilder(page.rawValue).string

        case .signIn: "/sign-in"
        case .signUp: "/sign-up"
        case .resetPassword: "/reset-password"
        case .onboarding(let step): step.map { LinkBuilder("onboarding", $0.rawValue).string } ?? "/onboarding"
        case .paywall, .account, .report, .blockedPlayers, .privacyChoices, .maintenance, .updateRequired, .lichessCallback: nil
        }
    }
}

extension TrainSessionLink {
    var webPath: String {
        let bank = LinkBuilder("train", "bank", "session")
        let puzzles = LinkBuilder("train", "puzzles")
        switch self {
        case .resume(let ref): return LinkBuilder("train", "session", ref).string
        case .daily: return bank.adding("plan", "1").string
        case .due(let source): return bank.adding("from", source == .hub ? nil : source.rawValue).string
        case .cards(let keys, let source):
            let one = keys.count == 1
            return bank.adding(one ? "card" : "cards", keys.joined(separator: ","))
                .adding("from", source == (one ? .solveOne : .bank) ? nil : source.rawValue).string
        case .game(let ref, let source):
            return bank.adding("game", ref).adding("from", source == .reviewComplete ? nil : source.rawValue).string
        case .filter(let theme, let phase, let source, let practice, let from):
            return bank.adding("theme", theme).adding("phase", phase?.rawValue).adding("source", source?.rawValue)
                .adding("practice", if: practice).adding("from", from == .bank ? nil : from.rawValue).string
        case .puzzles(let theme, let count, let picker, let source):
            return puzzles.adding("theme", theme).adding("n", count).adding("pick", if: picker)
                .adding("source", source == .nav ? nil : source.rawValue).string
        }
    }
}
